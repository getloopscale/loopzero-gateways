/**
 * `DeliveryRouter` — outbound dispatch by platform (T3.1, ADR D175).
 *
 * The router holds a map of `platform → adapter` and forwards
 * `DeliveryRequest` to the right adapter's `sendMessage`. Composes
 * with `Cron` from `loopzero-sdk` for scheduled delivery — the
 * router is the "WHERE to send", Cron is the "WHEN to fire".
 *
 * @public
 */

import type {
  BasePlatformAdapter,
  OutboundAttachment,
  OutboundButtonRows,
  SendResult,
} from "../adapter/base.js";
import type { CardSpec } from "../adapter/card.js";
import type { PlatformName } from "../types/message-event.js";
import { attachmentsOf, refuseUnsupportedAttachments } from "./attachments.js";
import { buttonsOf, refuseUnsupportedButtons } from "./buttons.js";
import { cardOf, refuseUnsupportedCard } from "./cards.js";

/** Target for an outbound delivery. */
export interface DeliveryTarget {
  readonly platform: PlatformName;
  readonly channel: {
    readonly id: string;
    readonly type: "dm" | "group" | "thread";
    readonly topicId?: string;
  };
}

/** Full outbound request: target + content. */
export interface DeliveryRequest extends DeliveryTarget {
  readonly text: string;
  readonly format?: "plain" | "markdown" | "html";
  readonly replyTo?: string;
  /** Images, audio clips and files to send with the text; an empty list is left out (B-674). */
  readonly attachments?: ReadonlyArray<OutboundAttachment>;
  /** Rows of buttons under the text; an empty list is left out (issue #4). */
  readonly buttons?: OutboundButtonRows;
  /** A card to show after the text, which may then be empty (issue #18). */
  readonly card?: CardSpec;
}

/**
 * Routes outbound requests to the correct adapter.
 *
 * **Contract:**
 * - `register` is last-writer-wins by platform.
 * - `send` with unknown platform returns `{ ok: false, code: "no_adapter" }`.
 * - `send` never throws on platform errors (delegates to adapter's SendResult).
 * - `send` with attachments refuses with `attachments_unsupported`, calling no `sendMessage`, when
 *   the adapter does not declare `supportsAttachments`, or carries a file and the adapter does not
 *   declare `fileUpload`; a file over the declared limit is refused with `attachment_too_large`.
 * - `send` with buttons refuses with `buttons_unsupported` or `invalid_buttons`, calling no
 *   `sendMessage`, when the adapter's `capabilities.buttons` does not cover them.
 * - `send` with a card refuses with `cards_unsupported` or `invalid_card` in the same way.
 *
 * @public
 */
export class DeliveryRouter {
  private readonly adapters = new Map<PlatformName, BasePlatformAdapter>();

  register(adapter: BasePlatformAdapter): void {
    this.adapters.set(adapter.platform, adapter);
  }

  async send(req: DeliveryRequest): Promise<SendResult> {
    const adapter = this.adapters.get(req.platform);
    if (adapter === undefined) {
      return {
        ok: false,
        error: { code: "no_adapter", message: `no adapter for platform "${req.platform}"` },
      };
    }
    const outbound = {
      channel: req.channel,
      text: req.text,
      ...(req.format !== undefined ? { format: req.format } : {}),
      ...(req.replyTo !== undefined ? { replyTo: req.replyTo } : {}),
      ...attachmentsOf(req.attachments),
      ...buttonsOf(req.buttons),
      ...cardOf(req.card),
    };
    return (
      refuseUnsupportedAttachments(adapter, outbound) ??
      refuseUnsupportedButtons(adapter, outbound) ??
      refuseUnsupportedCard(adapter, outbound) ??
      adapter.sendMessage(outbound)
    );
  }
}
