/**
 * `EmailAdapter` — Email platform adapter for `loopzero-gateway`
 * (Adoption Roadmap v1.4 #4; ADRs D327-D339).
 *
 * Stack: nodemailer (SMTP) + imapflow (IMAP IDLE) + mailparser (RFC 5322).
 * Inbound: IMAP IDLE preferred (D328), 15s poll fallback.
 * Outbound: SMTP via nodemailer + threading reciprocity (D337).
 *
 * @public
 */

import {
  BasePlatformAdapter,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  ReconnectBackoff,
  type SendResult,
} from "loopzero-gateway";

import { mapEmailError } from "./errors.js";
import { isAllowedSender, isAutomatedSender } from "./filters.js";
import { type FetchedMessage, type IImapClient, ImapClient } from "./imap-client.js";
import { normalizeEmail } from "./normalize.js";
import { refuseAttachments } from "./refuse-attachments.js";
import { SeenUidSet } from "./seen-uids.js";
import { type ISmtpClient, SmtpClient, type SmtpSendOptions } from "./smtp-client.js";
import { type ThreadContext, ThreadStore } from "./thread-store.js";
import type { EmailAdapterOptions, EmailCursor } from "./types.js";

const DEFAULT_POLL_INTERVAL_MS = 15_000;
/** The longest wait between two attempts to reopen a lost IMAP connection. */
const MAX_RECONNECT_DELAY_MS = 60_000;

/**
 * Last-resort report for a drain that rejected.
 *
 * `_drainUnseen` is written never to reject — it contains the fetch failure, and dispatch failures
 * are contained one level down. But both launch sites discard the promise, so that property is the
 * only thing standing between a future edit and an unhandled rejection, which under Node 22's
 * default ends the process. Nothing enforced it; this does, at the site that would pay for it (#41).
 */
function reportDrainFailure(err: unknown): void {
  console.error("[email] drain failed:", err instanceof Error ? err.message : err);
}

/**
 * The HTML alternative for a message whose caller declared a format.
 *
 * Two paths, and they carry different trust.
 *
 * `markdown` is ESCAPED and wrapped, never rendered: a markdown-to-HTML renderer is a
 * dependency this package does not have and does not need for the field to stop being
 * discarded. What the caller declared reaches the wire; converting the syntax is the
 * presenter's job, not the transport's.
 *
 * `html` is passed THROUGH, because that is what the caller declared it to be — escaping it
 * would make the value meaningless. **This is a trust boundary and it is the caller's to
 * hold.** A consumer whose text is influenced by untrusted input must not set
 * `format: "html"`; `markdown` is the safe declaration and it escapes. The alternative —
 * sanitising here — would need an HTML parser in a package that has no runtime dependencies,
 * and would silently alter a payload the caller said was already HTML.
 */
function htmlPartFor(text: string, format: "markdown" | "html"): string {
  if (format === "html") return text;
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<pre>${escaped}</pre>`;
}

export class EmailAdapter extends BasePlatformAdapter {
  readonly platform = "email" as const;
  private readonly options: EmailAdapterOptions;
  private readonly seenUids = new SeenUidSet();
  /** UIDs finished with in this batch, awaiting one `\Seen` command (#11). */
  private readonly pendingSeen = new Set<number>();
  private readonly threadStore = new ThreadStore();
  private imap: IImapClient | undefined;
  private smtp: ISmtpClient | undefined;
  private handler?: (event: GatewayMessageEvent) => Promise<void>;
  private connected = false;
  // EC-4: serialize concurrent _dispatchInbound calls.
  private dispatchQueue: Promise<void> = Promise.resolve();
  private pollTimer: NodeJS.Timeout | undefined;
  /** Set by `disconnect()`: a lost connection is then not reopened. */
  private stopping = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private readonly reconnectBackoff = new ReconnectBackoff({
    initialDelayMs: 1000,
    maxDelayMs: MAX_RECONNECT_DELAY_MS,
  });
  /** In-memory cursor (#348); mirrored to `options.cursorStore` when one is given. */
  private cursor: EmailCursor | undefined;

  constructor(opts: EmailAdapterOptions) {
    super();
    // EC-1 pattern (from Teams): validate non-empty at construction (fail fast).
    for (const k of ["address", "password", "imapHost", "smtpHost"] as const) {
      const v = opts[k];
      if (typeof v !== "string" || v.length === 0) {
        throw new TypeError(`EmailAdapter: ${k} is required and must be a non-empty string`);
      }
    }
    this.options = opts;
  }

  async connect(): Promise<boolean> {
    if (this.connected) return true;
    this.stopping = false;
    try {
      // Construct clients (test seams allow injection).
      const smtpFactory = this.options.__smtpFactory as ((cfg: unknown) => ISmtpClient) | undefined;
      const smtpConfig = {
        host: this.options.smtpHost,
        port: this.options.smtpPort ?? 587,
        secure: (this.options.smtpPort ?? 587) === 465,
        auth: { user: this.options.address, pass: this.options.password },
      };
      this.smtp = smtpFactory !== undefined ? smtpFactory(smtpConfig) : new SmtpClient(smtpConfig);
      await this.smtp.verify();
      // `connect()` resolves once the baseline is set; nothing is dispatched from inside it (#348).
      await this._openImap();
      this.connected = true;
      return true;
    } catch (err) {
      console.error("[email] connect failed:", err instanceof Error ? err.message : err);
      await this.disconnect().catch(() => {});
      return false;
    }
  }

  /** A fresh IMAP client, watched for loss of its connection. */
  private _newImapClient(): IImapClient {
    const imapFactory = this.options.__imapFactory as ((cfg: unknown) => IImapClient) | undefined;
    const config = {
      host: this.options.imapHost,
      port: this.options.imapPort ?? 993,
      secure: true,
      auth: { user: this.options.address, pass: this.options.password },
    };
    const client = imapFactory !== undefined ? imapFactory(config) : new ImapClient(config);
    client.onConnectionLost((cause) => this._imapLost(client, cause));
    return client;
  }

  /**
   * Open IMAP, keep or take the cursor, and start watching: IDLE when the server has it, a poll
   * otherwise. Used by `connect()` and by every reconnect, so a reconnect resumes from the cursor
   * and dispatches what arrived while the connection was down.
   */
  private async _openImap(): Promise<void> {
    const imap = this._newImapClient();
    this.imap = imap;
    try {
      await imap.connect();
      await this._establishCursor(imap);
      if (imap.supportsIdle()) {
        await imap.startIdle(() => {
          void this._drainUnseen().catch(reportDrainFailure);
        });
        // Mail that arrived between the baseline and IDLE starting.
        void this._drainUnseen().catch(reportDrainFailure);
      } else {
        const intervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
        this.pollTimer = setInterval(() => {
          void this._drainUnseen().catch(reportDrainFailure);
        }, intervalMs);
      }
      this.reconnectBackoff.opened();
    } catch (err) {
      if (this.imap === imap) this.imap = undefined;
      await imap.disconnect().catch(() => {});
      throw err;
    }
  }

  /**
   * The IMAP connection dropped (a reset, a timeout, the server going away). The adapter stays
   * connected from its caller's view and opens a new IMAP connection with growing delays until
   * one succeeds or `disconnect()` is called. Without this a dropped link ended inbound mail for
   * the life of the process while `connect()` had answered true.
   */
  private _imapLost(client: IImapClient, cause: Error | undefined): void {
    if (this.stopping || this.imap !== client) return;
    console.error(
      `[email] IMAP connection lost (${cause?.message ?? "closed by the server"}); reconnecting`,
    );
    this.imap = undefined;
    this._stopPolling();
    void client.disconnect().catch(() => {});
    this._scheduleReconnect();
  }

  private _scheduleReconnect(): void {
    if (this.stopping || this.reconnectTimer !== undefined) return;
    const delay = this.reconnectBackoff.nextDelayMs() ?? MAX_RECONNECT_DELAY_MS;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      // `_reconnectImap` handles a failed attempt itself; this catches anything thrown outside its
      // try (a logger that throws), so a reconnect bug is logged and retried, not an unhandled rejection.
      this._reconnectImap().catch((err: unknown) => {
        console.error(
          "[email] IMAP reconnect crashed (will retry):",
          err instanceof Error ? err.message : err,
        );
        this._scheduleReconnect();
      });
    }, delay);
  }

  private async _reconnectImap(): Promise<void> {
    if (this.stopping) return;
    try {
      await this._openImap();
      if (this.stopping) {
        await this.imap?.disconnect().catch(() => {});
        this.imap = undefined;
      }
    } catch (err) {
      console.error(
        "[email] IMAP reconnect failed (will retry):",
        err instanceof Error ? err.message : err,
      );
      this._scheduleReconnect();
    }
  }

  private _stopPolling(): void {
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  async disconnect(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this._stopPolling();
    if (this.imap !== undefined) {
      await this.imap.disconnect().catch(() => {});
      this.imap = undefined;
    }
    if (this.smtp !== undefined) {
      await this.smtp.close().catch(() => {});
      this.smtp = undefined;
    }
    this.connected = false;
    this.handler = undefined;
    this.seenUids.clear();
    this.threadStore.clear();
  }

  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.sendText(out);
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "Empty text rejected." } };
    }
    if (!this.connected || this.smtp === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "EmailAdapter not connected." },
      };
    }
    const to = out.channel.id;
    const topicId = out.channel.topicId;
    const context = topicId !== undefined ? this.threadStore.lookup(topicId) : undefined;
    const { subject, inReplyTo, references } = replyHeaders(context);

    const from =
      this.options.fromName !== undefined
        ? { name: this.options.fromName, address: this.options.address }
        : this.options.address;
    try {
      const base = {
        from,
        to,
        subject,
        text: out.text,
        ...(inReplyTo !== undefined ? { inReplyTo } : {}),
        ...(references !== undefined ? { references } : {}),
      };
      // Sent ALONGSIDE `text`, never instead of it: a plain-text reader shows the text part, so
      // a client that cannot render HTML still gets the message.
      const html =
        out.format === "markdown" || out.format === "html"
          ? htmlPartFor(out.text, out.format)
          : undefined;

      const messageId = await sendWithTextFallback(this.smtp, base, html);
      return { ok: true, messageId };
    } catch (err) {
      return { ok: false, error: mapEmailError(err) };
    }
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H: replace any previous subscription.
    this.handler = handler;
    // The guard is not decoration. Without it, onInbound(A) -> onInbound(B) ->
    // A's stale unsubscribe clears B, and inbound delivery stops permanently
    // with nothing logged. Email and Teams were the only two adapters of ten
    // missing it, and no test anywhere exercised the A->B->unsubA sequence.
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }

  /**
   * Load the cursor, and baseline it at the mailbox's UIDNEXT when there is none or its
   * UIDVALIDITY no longer matches (the UIDs it counted are gone). Existing mail is not dispatched.
   */
  private async _establishCursor(imap: IImapClient): Promise<void> {
    const store = this.options.cursorStore;
    const status = await imap.mailboxStatus();
    const known = this.cursor ?? (await store?.load());
    if (known !== undefined && known.uidValidity === status.uidValidity) {
      this.cursor = known;
      return;
    }
    this.cursor = { uidValidity: status.uidValidity, uid: status.uidNext };
    await store?.save(this.cursor);
  }

  /** @internal — drain UNSEEN past the cursor once and dispatch each. */
  private async _drainUnseen(): Promise<void> {
    if (this.imap === undefined || this.cursor === undefined) return;
    const since = this.cursor.uid;
    let messages: FetchedMessage[] = [];
    try {
      messages = await this.imap.fetchUnseen(since);
    } catch (err) {
      console.error("[email] fetchUnseen failed:", err instanceof Error ? err.message : err);
      return;
    }
    // `N:*` always includes the last message even when it is below N.
    messages = messages.filter((m) => m.uid >= since);
    for (const msg of messages) {
      this._dispatchInbound(msg.uid, msg.source, msg.headers);
    }
    await this._advanceCursor(messages);
    // Chain the flush behind this batch's dispatches rather than awaiting them
    // here: `connect()` calls this, and blocking it on a large backlog is the
    // slow-connect problem, not something to make worse.
    this.dispatchQueue = this.dispatchQueue.then(() => this._flushSeen());
  }

  private async _advanceCursor(messages: readonly FetchedMessage[]): Promise<void> {
    if (this.cursor === undefined || messages.length === 0) return;
    const next = Math.max(...messages.map((m) => m.uid)) + 1;
    if (next <= this.cursor.uid) return;
    this.cursor = { uidValidity: this.cursor.uidValidity, uid: next };
    try {
      await this.options.cursorStore?.save(this.cursor);
    } catch (err) {
      console.error("[email] could not save cursor:", err instanceof Error ? err.message : err);
    }
  }

  /**
   * EC-4: serialize concurrent IDLE dispatches so seen-check is atomic.
   * Fire-and-forget: never throws; errors logged.
   */
  private _dispatchInbound(
    uid: number,
    rawBuffer: Buffer,
    headers: Map<string, string>,
  ): Promise<void> {
    this.dispatchQueue = this.dispatchQueue.then(() =>
      this._dispatchInboundInner(uid, rawBuffer, headers).catch((err) =>
        console.error("[email] dispatch error:", err instanceof Error ? err.message : err),
      ),
    );
    return this.dispatchQueue;
  }

  private async _dispatchInboundInner(
    uid: number,
    rawBuffer: Buffer,
    headers: Map<string, string>,
  ): Promise<void> {
    if (this.seenUids.has(uid)) return;
    this.seenUids.add(uid);

    try {
      await this._dispatchOrDrop(uid, rawBuffer, headers);
    } finally {
      // Every exit records, including the drops. A discarded message is finished
      // with, and leaving it UNSEEN means downloading and re-parsing it on
      // every drain forever — most of the 166-message backlog measured on the
      // live mailbox was old own-address probes being re-read and re-thrown-away.
      //
      // Recorded AFTER the attempt, not before: a crash in the window between
      // the two costs at most a duplicate of the single in-flight message,
      // where flagging first would lose it silently. Duplicates are visible and
      // apologisable; a support email nobody ever answers is neither.
      this.pendingSeen.add(uid);
    }
  }

  /**
   * Flush the batch to the server. Never throws — a mailbox we cannot flag is
   * not worth dropping mail over; those UIDs simply come back on the next drain.
   */
  private async _flushSeen(): Promise<void> {
    if (this.imap === undefined || this.pendingSeen.size === 0) return;
    const uids = [...this.pendingSeen];
    this.pendingSeen.clear();
    try {
      await this.imap.markSeen(uids);
    } catch (err) {
      console.error(
        `[email] could not flag ${uids.length} message(s) \\Seen (they will be re-delivered):`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async _dispatchOrDrop(
    uid: number,
    rawBuffer: Buffer,
    headers: Map<string, string>,
  ): Promise<void> {
    const event = await normalizeEmail(rawBuffer, {
      botAddress: this.options.address,
      ...(this.options.maxBodyChars !== undefined
        ? { maxBodyChars: this.options.maxBodyChars }
        : {}),
    });

    // EC-1 (CRITICAL): drop own-address loopback BEFORE anything else.
    if (event.email.fromAddress === this.options.address.toLowerCase()) {
      console.warn(`[email] dropped own-address loopback (uid=${uid})`);
      return;
    }
    // D332: drop automated senders unless explicitly allowed.
    if (
      this.options.allowAutomated !== true &&
      isAutomatedSender(event.email.fromAddress, headers)
    ) {
      console.warn(`[email] dropped automated sender: ${event.email.fromAddress}`);
      return;
    }
    // D333 + EC-3: enforce allowlist (both sides normalized via extractAddr).
    if (!isAllowedSender(event.email.fromAddress, this.options.allowedSenders)) {
      console.warn(`[email] sender not in allowlist: ${event.email.fromAddress}`);
      return;
    }
    // Record thread context for outbound reciprocity.
    this.threadStore.recordFromInbound(event);

    if (this.handler !== undefined) await this.handler(event);
  }

  /** Test seams. @internal */
  get _seenUidsSize(): number {
    return this.seenUids.size;
  }
  get _threadStoreSize(): number {
    return this.threadStore.size;
  }
  /** Test seam — wait for queued dispatches to drain. @internal */
  async _drainDispatchQueue(): Promise<void> {
    await this.dispatchQueue;
  }
  /** Test seam — drain IMAP UNSEEN now + flush dispatch queue. @internal */
  async _drainNow(): Promise<void> {
    await this._drainUnseen();
    await this.dispatchQueue;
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
}

/**
 * The subject and threading headers of a send: a reply's when the topic has a thread, a fresh
 * subject otherwise. Extracted from `sendText` unchanged (B-674) to keep it under the complexity
 * limit once it was renamed from `sendMessage`.
 */
function replyHeaders(context: ThreadContext | undefined): {
  subject: string;
  inReplyTo?: string;
  references?: readonly string[];
} {
  if (context === undefined) return { subject: "Message from agent" };
  return {
    subject: context.subject.startsWith("Re:") ? context.subject : `Re: ${context.subject}`,
    inReplyTo: context.lastMessageId,
    // EC-6: dedup the chain.
    references: Array.from(new Set([...context.references, context.lastMessageId])),
  };
}

/**
 * Send `base` with its html part, and once more as text alone if the server refuses the html.
 *
 * ADR-2: an undelivered message is worse than an unformatted one. A server that refuses the html
 * part still accepts the text one, and the recipient reading a plain-text client would never have
 * seen the difference. Only attempted when there WAS an html part — otherwise this would retry a
 * send that failed for some entirely other reason.
 */
async function sendWithTextFallback(
  smtp: ISmtpClient,
  base: SmtpSendOptions,
  html: string | undefined,
): Promise<string> {
  try {
    return await smtp.send(html === undefined ? base : { ...base, html });
  } catch (err) {
    if (html === undefined) throw err;
    process.stderr.write(
      "[gateway-email] the server rejected the html part; retrying with text only\n",
    );
    return smtp.send(base);
  }
}
