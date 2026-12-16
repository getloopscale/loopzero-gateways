/**
 * Thread context store (ADR D337). Records `{subject, references, lastMessageId}`
 * per inbound `Message-ID`; consumed on outbound to reconstruct threading headers.
 *
 * Capped at 1000 entries with FIFO eviction (matches WhatsApp / Teams pattern).
 *
 * @internal
 */

import type { EmailMessageEvent } from "loopzero-gateway";

/**
 * Sentinel runtime export — workaround for rollup-plugin-dts deep type-only
 * re-export bug. The marker is INTENTIONALLY orphan: it forces rollup-plugin-dts
 * to keep the module in the bundle so re-exports from `index.ts` resolve.
 *
 * @knipignore
 */
export const __threadStoreMarker: unique symbol = Symbol("thread-store");

/** What a reply needs in order to land in the same mail thread as the message it answers. */
export interface ThreadContext {
  readonly subject: string;
  readonly references: readonly string[];
  readonly lastMessageId: string;
}

/**
 * In-memory map from conversation id to the headers a threaded reply needs.
 *
 * Bounded at `MAX_SIZE` entries and evicted oldest-first: a long-running bot would otherwise retain
 * every thread it ever saw. State is per-process and deliberately not persisted — a restart loses
 * threading, which degrades a reply to a new thread rather than losing the reply.
 */
export class ThreadStore {
  private readonly map = new Map<string, ThreadContext>();
  static readonly MAX_SIZE = 1000;

  recordFromInbound(event: EmailMessageEvent): void {
    const ctx: ThreadContext = {
      subject: event.email.subject,
      references: event.email.references ?? referencesFromInReplyTo(event.email.inReplyTo),
      lastMessageId: event.email.messageId,
    };
    // FIFO eviction.
    if (this.map.size >= ThreadStore.MAX_SIZE && !this.map.has(event.email.messageId)) {
      const firstKey = this.map.keys().next().value;
      if (firstKey !== undefined) this.map.delete(firstKey);
    }
    this.map.delete(event.email.messageId);
    this.map.set(event.email.messageId, ctx);
  }

  lookup(topicId: string): ThreadContext | undefined {
    return this.map.get(topicId);
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

/**
 * RFC 5322 section 3.6.4: a parent with no References but a single In-Reply-To id contributes that
 * id, so the reply still points at the start of the conversation. With more than one id, the RFC
 * builds References from the parent's Message-ID alone.
 */
function referencesFromInReplyTo(inReplyTo: string | undefined): readonly string[] {
  if (inReplyTo === undefined || /\s/.test(inReplyTo)) return [];
  return [inReplyTo];
}
