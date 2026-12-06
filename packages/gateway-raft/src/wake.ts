/**
 * What a wake hint from `raft agent bridge` is, and the event it becomes.
 *
 * Raft documents a wake hint as content-free: it says that a conversation has something pending,
 * never what (https://docs.raft.build, "Wake-ups, inbox acknowledgement, and status", read
 * 2026-12-01). The bridge forwards each hint to the runtime's loopback endpoint as a JSON object
 * whose exact fields Raft does not document; OpenClaw's Raft channel, the reference runtime for
 * this bridge, requires one of the id fields below and refuses any field that could carry a
 * message body. This module applies the same rules, so a payload OpenClaw would refuse is refused
 * here too.
 */

import type { MessageEvent as GatewayMessageEvent } from "loopzero-gateway";

import type { ResolvedMessage } from "./resolve.js";

/** The fields that may name a wake, in the order they are read. */
export const WAKE_ID_FIELDS = [
  "eventId",
  "attemptId",
  "messageId",
  "delivery_id",
  "wake_id",
  "id",
] as const;

/** Field names that would carry message content; a wake with any of them, at any depth, is refused. */
const CONTENT_FIELDS: ReadonlySet<string> = new Set([
  "body",
  "content",
  "message",
  "messages",
  "preview",
  "snippet",
  "text",
]);

/**
 * A Raft send target as the CLI prints it: `#channel`, `#channel:<8hex>` (a thread), `dm:@peer`
 * or `dm:@peer:<8hex>`. Anything else is not something `raft message send --target` takes.
 */
const SEND_TARGET = /^(?:#[^\s#]\S*|dm:@\S+)$/;

/** Whether `value` is a target `raft message send --target` takes. */
export function isRaftSendTarget(value: string): boolean {
  return SEND_TARGET.test(value);
}

/** A wake hint the adapter accepts. */
export interface WakeHint {
  /** The stable id the bridge gave this delivery; the replay key. */
  readonly eventId: string;
  /** The reply target of the pending message, when the hint carries a usable one. */
  readonly target?: string;
  /** The Raft id of the pending message (`messageId`), when the hint names one. */
  readonly messageId?: string;
  /** The payload as received; content-free by the time it is here. */
  readonly raw: Readonly<Record<string, unknown>>;
}

/** Why a wake payload was refused, worded for the bridge's log. */
export type WakeRefusal =
  | { readonly reason: "not_an_object"; readonly message: string }
  | { readonly reason: "carries_content"; readonly message: string }
  | { readonly reason: "no_event_id"; readonly message: string };

function carriesContent(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(carriesContent);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, child]) => CONTENT_FIELDS.has(key.toLowerCase()) || carriesContent(child),
  );
}

function eventIdOf(payload: Readonly<Record<string, unknown>>): string | undefined {
  for (const field of WAKE_ID_FIELDS) {
    const value = payload[field];
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/** The accepted hint for a parsed JSON payload, or why it is refused. */
export function parseWakeHint(payload: unknown): WakeHint | WakeRefusal {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { reason: "not_an_object", message: "Wake payload must be a JSON object." };
  }
  const raw = payload as Readonly<Record<string, unknown>>;
  if (carriesContent(raw)) {
    return { reason: "carries_content", message: "Wake payload must not include message content." };
  }
  const eventId = eventIdOf(raw);
  if (eventId === undefined) {
    return {
      reason: "no_event_id",
      message: `Wake payload must include one of ${WAKE_ID_FIELDS.join(", ")}.`,
    };
  }
  const target = raw.target;
  const messageId = raw.messageId;
  return {
    eventId,
    raw,
    ...(typeof target === "string" && isRaftSendTarget(target) ? { target } : {}),
    ...(typeof messageId === "string" && messageId !== "" ? { messageId } : {}),
  };
}

/** The CLI prefix the wake text tells the agent to use: `raft` or `raft --profile <slug>`. */
function cliPrefix(command: string, profile: string | undefined): string {
  return profile === undefined ? command : `${command} --profile ${profile}`;
}

/**
 * The text of a wake event. A wake carries no message, so the text tells the agent how to read
 * what is pending with the Raft CLI, in the commands Raft documents for an external agent.
 */
export function wakeText(command: string, profile: string | undefined, target?: string): string {
  const raft = cliPrefix(command, profile);
  const where =
    target === undefined
      ? `Run \`${raft} inbox check\` to list unread conversations, then the \`read:\` command each row prints.`
      : `The pending message is in \`${target}\`. Read it with \`${raft} inbox read --target "${target}"\` (on a server without inbox items, \`${raft} message read --target "${target}" --unread\`).`;
  return [
    "Raft wake hint received: something is pending for this agent in Raft.",
    where,
    `Reply with \`${raft} message send --target <target>\`, the text on stdin.`,
  ].join("\n");
}

/** The gateway event for an accepted hint. */
export function wakeEvent(
  hint: WakeHint,
  context: { readonly command: string; readonly profile?: string; readonly receivedAt: number },
): GatewayMessageEvent {
  const agent = context.profile ?? "raft";
  return {
    id: hint.eventId,
    platform: "raft",
    sender: { id: agent, displayName: "Raft" },
    channel: { id: hint.target ?? `raft:${agent}`, type: "dm" },
    text: wakeText(context.command, context.profile, hint.target),
    receivedAt: context.receivedAt,
    raft: { messageId: hint.eventId, senderId: agent, raw: hint.raw },
  } as GatewayMessageEvent;
}

/** The channel type of a send target: a direct message, a thread (`<conversation>:<8 hex>`) or a channel. */
function channelTypeOf(target: string): "dm" | "group" | "thread" {
  if (/:[0-9a-f]{8}$/.test(target)) return "thread";
  return target.startsWith("dm:") ? "dm" : "group";
}

/**
 * The gateway event for a hint whose message was resolved: its text, author and conversation as
 * the Raft server reported them. Raft wakes an agent only for what is addressed to it (a direct
 * message, a mention, a thread it follows), so the event is marked addressed.
 */
export function resolvedEvent(
  hint: WakeHint,
  message: ResolvedMessage,
  receivedAt: number,
): GatewayMessageEvent {
  return {
    id: hint.eventId,
    platform: "raft",
    sender: { id: message.author, username: message.author, displayName: message.author },
    channel: { id: message.target, type: channelTypeOf(message.target) },
    text: message.text,
    addressed: true,
    receivedAt,
    raft: { messageId: hint.messageId ?? hint.eventId, senderId: message.author, raw: hint.raw },
  } as GatewayMessageEvent;
}

/**
 * Wake ids seen in the last `ttlMs`, at most `maxEntries` of them (the oldest leaves first). Raft
 * retries a wake it is not sure arrived, so a repeated id is acknowledged and not handled again.
 * Held in memory: a restart forgets it.
 */
export class WakeReplayGuard {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    private readonly ttlMs = 24 * 60 * 60 * 1000,
    private readonly maxEntries = 10_000,
  ) {}

  /** `true` the first time `id` is claimed inside the window; `false` for a replay. */
  claim(id: string): boolean {
    const now = this.now();
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt > now) break;
      this.seen.delete(key);
    }
    const expiresAt = this.seen.get(id);
    if (expiresAt !== undefined && expiresAt > now) return false;
    this.seen.delete(id);
    this.seen.set(id, now + this.ttlMs);
    if (this.seen.size > this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }

  /** Forget `id`, so a redelivery of it is handled. */
  release(id: string): void {
    this.seen.delete(id);
  }
}
