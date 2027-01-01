/**
 * `WhatsAppAdapter` — WhatsApp platform adapter for `loopzero-gateway`
 * (Adoption Roadmap v1.4 #2; ADRs D303-D314).
 *
 * Multi-backend (Cloud + Web) — backend chosen via `WhatsAppAdapterOptions.backend`.
 * Backend-agnostic adapter delegates lifecycle + send + subscribe through the
 * `WhatsAppBackend` seam (D303).
 *
 * @public
 */

import {
  type AdapterCapabilities,
  BasePlatformAdapter,
  type FileUploadCapability,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
  type WhatsAppMessageEvent,
} from "loopzero-gateway";
import { parseAllowedSenders } from "./allowlist.js";
import { WhatsAppBaileysBackend } from "./backend/baileys/index.js";
import { WhatsAppCloudBackend } from "./backend/cloud/index.js";
import type { MetaWebhookEnvelope } from "./backend/cloud/types.js";
import { normalizeInboundMessages } from "./backend/cloud/webhook.js";
import { WhatsAppWebBackend } from "./backend/web/index.js";
import type {
  WhatsAppBackend,
  WhatsAppInboundEvent,
  WhatsAppOutboundFile,
  WhatsAppSendResult,
  WhatsAppStatusReceipt,
} from "./backend-types.js";
import { ConfigurationError } from "./errors.js";
import { isForAnotherNumber } from "./foreign-number.js";
import { digitsOnly, type InboundRules } from "./inbound-rules.js";
import { decideForOwnNumber, requireOwnPhoneNumberId } from "./own-number.js";
import {
  hasAttachments,
  outboundFilesOf,
  refuseAttachments,
  WHATSAPP_MAX_CAPTION,
} from "./send-files.js";
import { splitForWhatsApp, WHATSAPP_MAX_TEXT } from "./split.js";
import type {
  WhatsAppAdapterCommonOptions,
  WhatsAppAdapterOptions,
  WhatsAppBaileysConfig,
  WhatsAppCloudConfig,
  WhatsAppWebConfig,
} from "./types.js";

export type {
  WhatsAppAdapterCommonOptions,
  WhatsAppAdapterOptions,
  WhatsAppBaileysConfig,
  WhatsAppCloudConfig,
  WhatsAppWebConfig,
} from "./types.js";
export { digitsOnly };

/**
 * Fail at the boundary when a required option is missing or blank.
 *
 * A factory that returns an adapter with an empty token has moved the error away from its
 * cause: the stack then names a send, and the mistake was in construction
 * (`rules/error-handling.md` § 2).
 */
function requireNonEmpty(entries: ReadonlyArray<readonly [string, string | undefined]>): void {
  for (const [name, value] of entries) {
    if (value === undefined || value.trim().length === 0) {
      throw new ConfigurationError({
        code: "missing_option",
        message: `gateway-whatsapp: ${name} is required and must not be empty.`,
      });
    }
  }
}

/** What a backend answered to one send, in the gateway's shape. */
function resultOf({ ok, wamid, error }: WhatsAppSendResult): SendResult {
  if (ok) return wamid !== undefined ? { ok, messageId: wamid } : { ok };
  return {
    ok,
    error: { code: error?.code ?? "unknown", message: error?.message ?? "Send failed." },
  };
}

/**
 * Adapter facade. Implements `BasePlatformAdapter` (D172).
 *
 * Use `WhatsAppAdapter.fromCloud(config)` or `WhatsAppAdapter.fromWeb(config)`. The
 * constructor stays available for tests and for a backend of your own.
 */
export class WhatsAppAdapter extends BasePlatformAdapter {
  override get capabilities(): AdapterCapabilities {
    return { ...super.capabilities, maxMessageChars: WHATSAPP_MAX_TEXT, threads: false };
  }

  readonly platform = "whatsapp" as const;
  /** Whether the backend sends pictures and files. Baileys does; Cloud and web send text only. */
  override readonly supportsAttachments: boolean = false;
  override readonly fileUpload: FileUploadCapability | undefined = undefined;
  private readonly backendImpl: WhatsAppBackend;
  /**
   * The bot's number, digits only. Kept as its own field because the documented construction
   * path is tested by reading it (`fromCloud` defaulting it to the phone number id).
   */
  private readonly botPhoneId: string;
  /** The sender allowlist and group rule the inbound path decides by. */
  private readonly rules: InboundRules;
  /**
   * The Cloud phone number id this adapter answers for, read from the backend's declared
   * `phoneNumberId` at construction (so `fromCloud`, `new WhatsAppAdapter(new WhatsAppCloudBackend(...))`
   * and any backend declaring the field decide alike), `undefined` for a backend that declares none.
   * Meta signs every number of one app with one secret, so a signed message is only this adapter's
   * when its `phoneNumberId` is this one.
   */
  private readonly ownPhoneNumberId: string | undefined;
  /** Foreign phone number id endings already named on stderr, so each is reported once. */
  private readonly reportedForeignNumbers = new Set<string>();
  /** The rules both inbound paths share; `onInbound` skips the precondition (see `decideForOwnNumber`). */
  private readonly decide = (inbound: WhatsAppInboundEvent): WhatsAppMessageEvent | undefined =>
    decideForOwnNumber(inbound, this.ownPhoneNumberId, this.reportedForeignNumbers, this.rules);
  /** Mirrors the sibling adapters: guards connect() against opening a second session. */
  private connected = false;
  private handler?: (event: GatewayMessageEvent) => Promise<void>;
  private statusHandler?: (receipt: WhatsAppStatusReceipt) => Promise<void>;

  /** Whether the "this platform carries no format flag" warning has already been emitted. */
  private warnedAboutFormat = false;

  /**
   * Say, once, that a declared `format` has nowhere to go on this platform.
   *
   * WhatsApp's emphasis is INLINE — `*bold*`, `_italic_` — carried in the message text itself,
   * with no field on the request to set and no escape sequence to suppress it. So a caller
   * declaring `markdown` has already put the syntax in the text, and one declaring `html` is
   * asking for something the platform does not have.
   *
   * Reading the field is what turns a silent discard into a stated one — the swallowed-error
   * shape `rules/error-handling.md` refuses.
   *
   * @internal
   */
  private warnFormatUnsupported(format: string | undefined): void {
    // The "is there anything to say" question lives here rather than at the call site: a
    // `sendMessage` already at its complexity limit should ask one thing, not three.
    if (format === undefined || format === "plain") return;
    if (this.warnedAboutFormat) return;
    this.warnedAboutFormat = true;
    process.stderr.write(
      `[whatsapp] format="${format}" was declared, and WhatsApp cannot carry it as a flag — ` +
        "its emphasis is inline in the text. Sending as-is; this is logged once.\n",
    );
  }

  // EC-H: track unsubscribe handles so onInbound REPLACES instead of stacks.
  private inboundUnsubscribe?: () => void;
  private statusUnsubscribe?: () => void;

  /**
   * Build an adapter from a discriminated configuration.
   *
   * The entry point for configuration that arrives as **data** — read from a file, an
   * environment, or a tenant record — where the backend is a string rather than a decision
   * made in code. `fromCloud` / `fromWeb` are the direct forms when the choice is already
   * known at the call site.
   *
   * This is what `WhatsAppAdapterOptions` exists for. Until it had this consumer the union
   * was exported, documented and inert, which is the defect #47 was filed about, and the
   * first attempt at closing that issue left it inert — the factories took the config halves
   * directly and never the union.
   *
   * @throws {ConfigurationError} when a required option is missing or empty.
   * @public
   */
  static from(
    options: WhatsAppAdapterOptions,
    common: WhatsAppAdapterCommonOptions = {},
  ): WhatsAppAdapter {
    switch (options.backend) {
      case "cloud":
        return WhatsAppAdapter.fromCloud(options.cloud, common);
      case "web":
        return WhatsAppAdapter.fromWeb(options.web, common);
      case "baileys":
        return WhatsAppAdapter.fromBaileys(options.baileys, common);
    }
  }

  /**
   * Build a Baileys adapter.
   *
   * Unofficial, and no amount of code changes that: it automates a WhatsApp Web session,
   * which Meta's terms do not sanction and which can get a number banned. Use a number
   * created for this, never a personal one. Prefer {@link WhatsAppAdapter.fromCloud} unless
   * the number has no Cloud API access.
   *
   * Unlike {@link WhatsAppAdapter.fromWeb} it embeds no browser — it speaks the multi-device
   * protocol over a WebSocket. `baileys` is an optional peer dependency; it is loaded lazily
   * at connect, so a consumer who never calls this never needs it installed.
   *
   * `botPhoneId` has nothing to default from here, so leaving it unset while `requireMention`
   * is on (its default) drops every group message. The adapter logs when it does.
   *
   * @throws {ConfigurationError} when `sessionDir` is missing or empty.
   * @public
   */
  static fromBaileys(
    baileys: WhatsAppBaileysConfig,
    opts: WhatsAppAdapterCommonOptions = {},
  ): WhatsAppAdapter {
    requireNonEmpty([["sessionDir", baileys.sessionDir]]);
    return new WhatsAppAdapter(
      new WhatsAppBaileysBackend({
        sessionDir: baileys.sessionDir,
        ...(baileys.connectTimeoutMs !== undefined
          ? { connectTimeoutMs: baileys.connectTimeoutMs }
          : {}),
        ...(baileys.sendTimeoutMs !== undefined ? { sendTimeoutMs: baileys.sendTimeoutMs } : {}),
        ...(baileys.onQr !== undefined ? { onQr: baileys.onQr } : {}),
      }),
      opts,
    );
  }

  /**
   * Build a Cloud-API adapter.
   *
   * The construction path this package's docblock has named since it was written, and which
   * did not exist until #47 — a consumer following the only guidance the package gave wrote
   * code that would not compile.
   *
   * Prefer it over the constructor: it keeps `WhatsAppCloudBackend` an implementation detail
   * of this package rather than something every consumer imports and assembles.
   *
   * @throws {ConfigurationError} when a required credential is missing or empty.
   * @public
   */
  static fromCloud(
    cloud: WhatsAppCloudConfig,
    opts: WhatsAppAdapterCommonOptions = {},
  ): WhatsAppAdapter {
    // `appSecret` is deliberately NOT required: it verifies inbound webhook signatures
    // (`backend/cloud/index.ts`) and outbound never reads it. This repository's own
    // integration suite passes `""` for exactly that reason, so requiring it would have
    // locked an outbound-only consumer out of the path this factory exists to offer.
    requireNonEmpty([
      ["accessToken", cloud.accessToken],
      ["phoneNumberId", cloud.phoneNumberId],
    ]);
    // INFO-10: an empty apiVersion yields `https://graph.facebook.com//<id>`, because the
    // client's `?? "v18.0"` does not catch `""`. Absent is fine; blank is a mistake.
    if (cloud.apiVersion !== undefined) {
      requireNonEmpty([["apiVersion", cloud.apiVersion]]);
    }
    return new WhatsAppAdapter(
      new WhatsAppCloudBackend({
        accessToken: cloud.accessToken,
        phoneNumberId: cloud.phoneNumberId,
        appSecret: cloud.appSecret,
        ...(cloud.apiVersion !== undefined ? { apiVersion: cloud.apiVersion } : {}),
      }),
      { ...opts, botPhoneId: opts.botPhoneId ?? cloud.phoneNumberId },
    );
  }

  /**
   * Build a WhatsApp-Web adapter.
   *
   * Unofficial: it drives a real WhatsApp Web session through a browser, which Meta's terms
   * do not sanction and which can get a number banned. It also needs a browser this package
   * does not install. Prefer {@link WhatsAppAdapter.fromCloud} unless the number has no
   * Cloud API access.
   *
   * @throws {ConfigurationError} when `sessionId` is missing or empty.
   * @public
   */
  static fromWeb(web: WhatsAppWebConfig, opts: WhatsAppAdapterCommonOptions = {}): WhatsAppAdapter {
    requireNonEmpty([["sessionId", web.sessionId]]);
    return new WhatsAppAdapter(
      new WhatsAppWebBackend({
        sessionId: web.sessionId,
        ...(web.bridgeScriptPath !== undefined ? { bridgeScriptPath: web.bridgeScriptPath } : {}),
      }),
      opts,
    );
  }

  /** Construct from a pre-built backend. Prefer the factories; this is for tests and for a custom backend. */
  constructor(backendImpl: WhatsAppBackend, opts: WhatsAppAdapterCommonOptions = {}) {
    super();
    this.backendImpl = backendImpl;
    this.ownPhoneNumberId = backendImpl.phoneNumberId;
    this.fileUpload = backendImpl.fileUpload;
    this.supportsAttachments = backendImpl.fileUpload !== undefined;
    this.botPhoneId = digitsOnly(opts.botPhoneId ?? "");
    this.rules = {
      requireMention: opts.requireMention ?? true,
      botPhoneId: this.botPhoneId,
      // Absent and empty are different answers. Absent means the operator has not adopted the
      // filter, and delivery is unchanged. Empty means they configured one and named nobody, which
      // is a decision — `parseAllowedSenders` is fail-closed and honours it.
      allowedSenders:
        opts.allowedSenders === undefined ? undefined : parseAllowedSenders(opts.allowedSenders),
    };
  }

  /** Escape hatch (D180-style) for advanced features. */
  getBackend(): WhatsAppBackend {
    return this.backendImpl;
  }

  async connect(): Promise<boolean> {
    // Guard added 2026-08-17: this was the only adapter without one, so a second
    // connect() opened a second live WhatsApp session. Teams, SMS and Slack all
    // short-circuit here. Note it latches on SUCCESS only — a refused connect
    // must stay retryable, or one network blip becomes permanent.
    if (this.connected) return true;
    const ok = await this.backendImpl.connect();
    this.connected = ok;
    return ok;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.inboundUnsubscribe?.();
    this.inboundUnsubscribe = undefined;
    this.statusUnsubscribe?.();
    this.statusUnsubscribe = undefined;
    this.handler = undefined;
    this.statusHandler = undefined;
    await this.backendImpl.disconnect();
  }

  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return hasAttachments(out) ? this.sendFiles(out) : this.sendText(out);
  }

  /** The text as the caption of a single attachment, or ahead of them when it does not fit one. */
  private async sendFiles(out: OutboundMessage): Promise<SendResult> {
    if (this.fileUpload === undefined) return refuseAttachments();
    const files = await outboundFilesOf(out.attachments, this.fileUpload);
    if (!Array.isArray(files)) return files;
    const fitsCaption = files.length === 1 && out.text.length <= WHATSAPP_MAX_CAPTION;
    if (fitsCaption || out.text === "") return this.sendEach(files, out);
    const sent = await this.sendText(out);
    return sent.ok ? this.sendEach(files, { channel: out.channel, text: "" }) : sent;
  }

  /** One message per file, the first with the text as its caption and the quote, up to a failure. */
  private async sendEach(
    files: readonly WhatsAppOutboundFile[],
    out: OutboundMessage,
  ): Promise<SendResult> {
    const to = { to: out.channel.id, isGroup: out.channel.type === "group" };
    let last: SendResult = { ok: true };
    for (const [index, file] of files.entries()) {
      const head = index === 0 ? { text: out.text, replyTo: out.replyTo } : { text: "" };
      last = resultOf(await this.backendImpl.send({ ...to, ...head, file }));
      if (!last.ok) break;
    }
    return last;
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "Empty text rejected." } };
    }
    // EC-8: split filters empty parts internally.
    // WhatsApp has no formatting flag: emphasis is inline in the text. Reading the field
    // is what makes the discard visible rather than silent.
    this.warnFormatUnsupported(out.format);
    const parts = splitForWhatsApp(out.text);
    if (parts.length === 0) {
      return {
        ok: false,
        error: { code: "empty_text", message: "Text reduced to zero parts after splitting." },
      };
    }
    let lastWamid: string | undefined;
    const isGroup = out.channel.type === "group";
    for (const [index, part] of parts.entries()) {
      const r = await this.backendImpl.send({
        to: out.channel.id,
        isGroup,
        text: part,
        // One quote per answer: repeated on every part it would bury the answer.
        replyTo: index === 0 ? out.replyTo : undefined,
      });
      if (!r.ok) return resultOf(r);
      lastWamid = r.wamid;
    }
    return lastWamid !== undefined ? { ok: true, messageId: lastWamid } : { ok: true };
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H: replace any previous subscription.
    this.inboundUnsubscribe?.();
    this.handler = handler;

    // The bridge calls the handler it was created for, never `this.handler`: the backend hands a
    // signed batch whole to the bridge that accepted it, and re-reading the current handler per
    // message let a disconnect or unsubscribe inside the first message drop the rest of a batch
    // already answered 200. New batches stop at the backend, because `off()` removes the bridge.
    const off = this.backendImpl.onInbound(async (inbound) => {
      const event = this.decide(inbound);
      if (event === undefined) return;
      await handler(event);
    });
    this.inboundUnsubscribe = off;

    return () => {
      // Identity-guarded, like every sibling adapter. Without the guard this closure tore down
      // whatever subscription was CURRENT: `onInbound(A)` → `onInbound(B)` → A's stale `off()`
      // killed B's and nulled the handler, and the gateway went silent with no error. That is
      // the defect the cross-adapter contract exists to catch, and this adapter was exempted
      // from it by a comment claiming its mechanism gave "the same guarantee" — it had no
      // guard at all.
      if (this.handler === handler) {
        this.handler = undefined;
        off();
        this.inboundUnsubscribe = undefined;
      }
    };
  }

  /**
   * The event `onInbound` would hand its handler for this inbound message, or `undefined` when the
   * sender allowlist refuses it or the group rule drops it. A refusal writes the same stderr line
   * `onInbound` writes.
   *
   * It also drops a message addressed to another phone number id than the one the backend
   * declares (one app may serve several numbers under one secret), naming that id on stderr once.
   * A Cloud message on an adapter whose backend declares no `phoneNumberId` throws, as in
   * `toDeliverableEvents`; a WhatsApp Web or Baileys message has no number to compare.
   *
   * Pass the result to `deliver()`. Neither the backend nor the network is called.
   *
   * @throws {ConfigurationError} (`missing_phone_number_id`) for a Cloud message when the backend
   * declares no `phoneNumberId`.
   * @public
   */
  toDeliverableEvent(inbound: WhatsAppInboundEvent): WhatsAppMessageEvent | undefined {
    if (inbound.backend === "cloud") {
      requireOwnPhoneNumberId(this.ownPhoneNumberId, "toDeliverableEvent");
    }
    return this.decide(inbound);
  }

  /**
   * The events of one Meta Cloud webhook envelope that may reach the agent, in envelope order, with
   * the sender allowlist and the group rule applied. An audio message yields an event with empty
   * text and `event.audio` when the backend declares a `mediaSource` (a `WhatsAppCloudBackend`
   * does). Status receipts and other non-text messages yield no event, so a status-only envelope
   * returns `[]`. Each refused or dropped message writes the
   * same stderr line `onInbound` writes. Messages addressed to another `phone_number_id` are
   * dropped (see `toDeliverableEvent`).
   *
   * The adapter's backend must declare its `phoneNumberId`. `fromCloud` and any
   * `WhatsAppCloudBackend` do; a backend that wraps one by delegation must expose the field too.
   * Without it there is no number to compare, and every number of the Meta app would reach this
   * adapter's agent, so this method fails closed instead.
   *
   * The route that receives the webhook verifies `X-Hub-Signature-256` first (with
   * `verifyWebhookSignature`, or loopzero's `whatsapp()` route validator); this method does not. Meta redelivers on timeout, and
   * `event.whatsapp.wamid` is the key a route can use to ignore a repeat. Neither the backend nor
   * the network is called.
   *
   * @throws {ConfigurationError} (`missing_phone_number_id`) when the backend declares no
   * `phoneNumberId`.
   * @public
   */
  toDeliverableEvents(envelope: MetaWebhookEnvelope): WhatsAppMessageEvent[] {
    requireOwnPhoneNumberId(this.ownPhoneNumberId, "toDeliverableEvents");
    const events: WhatsAppMessageEvent[] = [];
    for (const inbound of normalizeInboundMessages(envelope, this.backendImpl.mediaSource)) {
      const event = this.toDeliverableEvent(inbound);
      if (event !== undefined) events.push(event);
    }
    return events;
  }

  /**
   * Status receipts (sent/delivered/read/failed). Adapter-specific (D307). A receipt names the
   * customer's number, so one addressed to another phone number id is dropped, as messages are.
   */
  onStatusReceipt(handler: (receipt: WhatsAppStatusReceipt) => Promise<void>): () => void {
    this.statusUnsubscribe?.();
    this.statusHandler = handler;
    const off = this.backendImpl.onStatusReceipt(async (r) => {
      if (isForAnotherNumber(r, this.ownPhoneNumberId, this.reportedForeignNumbers)) return;
      await this.statusHandler?.(r);
    });
    this.statusUnsubscribe = off;
    return () => {
      // Same identity guard, same reason. A stale unsubscribe must be a no-op.
      if (this.statusHandler === handler) {
        this.statusHandler = undefined;
        off();
        this.statusUnsubscribe = undefined;
      }
    };
  }

  /**
   * Deliver an event that arrived out of band — the ingest `onInbound` had no counterpart for (#83).
   *
   * One line over `runHandler`, which owns the containment: a handler is user code, its throw is
   * named as the handler's failure rather than the platform's, and delivery continues.
   */
  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.runHandler(this.handler, event);
  }

  /**
   * Deliver like {@link deliver}, but a throwing handler is logged by name only: its message can
   * carry the inbound text, which the webhook route must not write to a log line.
   *
   * @internal
   */
  async deliverQuietly(event: GatewayMessageEvent): Promise<"ok" | "no_handler" | "handler_threw"> {
    const handler = this.handler;
    if (handler === undefined) return "no_handler";
    try {
      await handler(event);
    } catch {
      process.stderr.write(`[whatsapp] handler threw\n`);
      return "handler_threw";
    }
    return "ok";
  }
}
