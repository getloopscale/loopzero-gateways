/**
 * `MatrixAdapter` — implements BasePlatformAdapter over matrix-js-sdk.
 * ADRs D413-D421.
 *
 * @public
 */

import {
  BasePlatformAdapter,
  type FileUploadCapability,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
} from "loopzero-gateway";

import { AliasCache } from "./alias.js";
import { loadMatrixSdk, type MatrixSdkClient } from "./client.js";
import { installIndexedDbStore, rustCryptoArgs, validateEncryptionOptions } from "./encryption.js";
import { ConfigurationError } from "./errors.js";
import { subscribeToInvites } from "./invite.js";
import { MatrixMediaError, type MediaEndpoint } from "./media.js";
import { matrixEventToMessageEvent } from "./normalize.js";
import type { MediaReadSource } from "./read-files.js";
import { refuseAttachments } from "./refuse-attachments.js";
import { replaceContent } from "./replace-content.js";
import { hasAttachments, readAttachments, uploadAttachment } from "./send-files.js";
import {
  type DecryptedEventSource,
  type SyncStateSource,
  subscribeToDecryptedEvents,
  subscribeToTimeline,
  type TimelineSubscription,
  waitForFirstSync,
} from "./sync.js";
import type { MatrixAdapterOptions, MatrixEventLike, MatrixRoomLike } from "./types.js";

const DEFAULT_FRESHNESS_MS = 60_000;

/** Synapse's default `max_upload_size` (`50M`), the adapter's default file limit. */
const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024;
const INITIAL_SYNC_LIMIT = 10;

export class MatrixAdapter extends BasePlatformAdapter {
  readonly platform = "matrix" as const;
  private readonly opts: MatrixAdapterOptions;
  private client: MatrixSdkClient | undefined;
  private subscription: TimelineSubscription | undefined;
  private decryptedSubscription: TimelineSubscription | undefined;
  private unsubscribeInvites: (() => void) | undefined;
  private inboundHandler: ((event: GatewayMessageEvent) => Promise<void>) | undefined;
  private readonly aliasCache = new AliasCache();
  private connected = false;
  private readonly warnedEncrypted = new Set<string>();
  /** Event ids already reported as undecryptable. */
  private readonly reportedUndecryptable = new Set<string>();
  /** True only between disconnect() and the next connect() — see #12. */
  private tearingDown = false;

  /**
   * `fetch` for the SDK that leaves teardown aborts unsettled instead of
   * rejecting (#12).
   *
   * A request aborted while we are tearing the client down has no consumer left
   * that could act on the outcome, so an unsettled promise costs a continuation
   * and nothing else; the alternative is a rejection with no handler anywhere,
   * which ends the host process. It is scoped to the teardown window on purpose:
   * a consumer using the `getClient()` escape hatch (D421) may pass its own
   * abort signal to `search()` or `slidingSync()` and MUST still see those
   * rejections, so outside teardown every error propagates untouched.
   */
  private teardownSafeFetch(): typeof globalThis.fetch {
    const base = globalThis.fetch.bind(globalThis);
    return (input, init) =>
      base(input, init).catch((err: unknown) => {
        if (this.tearingDown && isAbortError(err)) {
          return new Promise<Response>(() => {
            /* deliberately never settles — see the doc comment */
          });
        }
        throw err;
      });
  }

  constructor(opts: MatrixAdapterOptions) {
    super();
    if (opts.homeserverUrl.length === 0) {
      throw new ConfigurationError({
        code: "homeserver_url_required",
        message: 'gateway-matrix: opts.homeserverUrl is empty (e.g. "https://matrix.org")',
      });
    }
    if (opts.accessToken.length === 0) {
      throw new ConfigurationError({
        code: "access_token_required",
        message:
          "gateway-matrix: opts.accessToken is empty (Element → Settings → Help & About → Advanced → Access Token)",
      });
    }
    if (opts.userId.length === 0 || !opts.userId.startsWith("@")) {
      throw new ConfigurationError({
        code: "user_id_required",
        message: 'gateway-matrix: opts.userId must be a Matrix user id (e.g. "@bot:matrix.org")',
      });
    }
    if (opts.encryption !== undefined) validateEncryptionOptions(opts.encryption);
    const maxBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
      throw new ConfigurationError({
        code: "max_file_bytes_invalid",
        message: `gateway-matrix: opts.maxFileBytes must be a positive integer, received ${String(opts.maxFileBytes)}`,
      });
    }
    this.fileUpload = { maxBytes };
    this.opts = opts;
  }

  /** Matrix uploads to the content repository and sends `m.image` or `m.file`. */
  override readonly supportsAttachments = true;

  /** Images go out as `m.image`; files are declared by {@link fileUpload}. */
  protected override readonly attachmentKinds = ["image"] as const;

  /** Any media type, up to `opts.maxFileBytes` (default 50 MiB). */
  override readonly fileUpload: FileUploadCapability;

  /** Where the content repository is, and the token that may use it. */
  private mediaEndpoint(): MediaEndpoint {
    return {
      homeserverUrl: this.opts.homeserverUrl,
      accessToken: this.opts.accessToken,
      fetch: this.opts.__fetch ?? ((url, init) => globalThis.fetch(url, init)),
    };
  }

  async connect(): Promise<boolean> {
    if (this.connected) return true;
    this.tearingDown = false;
    try {
      const cfg = {
        baseUrl: this.opts.homeserverUrl,
        accessToken: this.opts.accessToken,
        userId: this.opts.userId,
        fetchFn: this.teardownSafeFetch(),
      };
      const factory = this.opts.__clientFactory;
      const create: ClientFactory =
        factory === undefined
          ? await loadMatrixSdk().then((sdk) => (c: ClientConfig) => sdk.createClient(c))
          : (c) => factory(c) as MatrixSdkClient;
      this.client = create(cfg);
      // Validate the credential BEFORE reporting success. `startClient` kicks
      // off the sync loop asynchronously and resolves whether or not the token
      // is any good — so connect() used to answer `true` for a token the server
      // rejects, leaving an operator with a healthy-looking adapter and total
      // silence. Every sibling adapter returns false here; this one did not,
      // and only a real homeserver could show it.
      const identity = await this.client.whoami();
      if (this.opts.encryption === undefined) {
        await this.client.startClient({ initialSyncLimit: INITIAL_SYNC_LIMIT });
      } else if (!(await this.startEncrypting(create, cfg, identity.device_id))) {
        return false;
      }
      this.attachSync();
      this.connected = true;
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[gateway-matrix] connect failed: ${msg}\n`);
      // A refused credential, or a configuration fault (a missing optional peer, a second store
      // directory), fails the same way on every retry: `false` tells the runner not to retry.
      // Anything else (the homeserver is down, DNS, 5xx) is thrown so a runner with a reconnect
      // policy retries it.
      if (isFinalConnectFailure(err)) return false;
      throw err;
    }
  }

  /**
   * Replace the client with one that encrypts, start it, and wait for its first sync. `false`
   * when encryption cannot start (said on stderr by `startCrypto`).
   *
   * @throws when the first sync fails, after stopping the client: left running, it would keep
   * syncing on an adapter that reported failure.
   */
  private async startEncrypting(
    create: ClientFactory,
    cfg: ClientConfig,
    deviceId: string | undefined,
  ): Promise<boolean> {
    const encrypting = await this.startCrypto(create, cfg, deviceId);
    this.client = encrypting;
    if (encrypting === undefined) return false;
    const firstSync = waitForFirstSync(encrypting as unknown as SyncStateSource);
    await encrypting.startClient({ initialSyncLimit: INITIAL_SYNC_LIMIT });
    try {
      await firstSync;
    } catch (err) {
      this.tearingDown = true;
      encrypting.stopClient();
      this.client = undefined;
      throw err;
    }
    return true;
  }

  /**
   * A client for this device with Rust crypto started on the on-disk store, or `undefined` (after
   * saying why on stderr) when encryption cannot start: the token has no device, the client has no
   * `initRustCrypto`, or the store does not open (most often a `storageKey` other than the one it
   * was created with). Each is final, so `connect()` answers `false`.
   *
   * @throws {ConfigurationError} from installing the store (see `installIndexedDbStore`).
   */
  private async startCrypto(
    create: ClientFactory,
    cfg: ClientConfig,
    deviceId: string | undefined,
  ): Promise<MatrixSdkClient | undefined> {
    const encryption = this.opts.encryption as NonNullable<MatrixAdapterOptions["encryption"]>;
    if (deviceId === undefined || deviceId.length === 0) {
      process.stderr.write(
        "[gateway-matrix] encryption needs a device, and whoami returned none for this access token; use a token from a login\n",
      );
      return undefined;
    }
    await (this.opts.__installCryptoStore ?? ((dir) => installIndexedDbStore(dir)))(
      encryption.storeDir,
    );
    const client = create({ ...cfg, deviceId });
    if (client.initRustCrypto === undefined) {
      process.stderr.write(
        "[gateway-matrix] encryption needs matrix-js-sdk's initRustCrypto, which this client does not have\n",
      );
      return undefined;
    }
    try {
      await client.initRustCrypto(rustCryptoArgs(encryption, this.opts.userId, deviceId));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        `[gateway-matrix] the crypto store in ${encryption.storeDir} did not open for device ${deviceId}: ${msg}. A storageKey or storagePassword other than the one the store was created with gives this error.\n`,
      );
      client.stopClient();
      return undefined;
    }
    return client;
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    // Issue #12. `stopClient()` aborts the requests still in flight, and the
    // AbortError escapes as an UNHANDLED rejection — the rejecting promise is
    // the SDK's own `authedRequest` wrapper, which no caller catches and which
    // we cannot reach. Node has terminated on unhandled rejections by default
    // since v15, so an application calling disconnect() inside a reconnect loop
    // could be killed by its own clean shutdown. Measured against a real
    // homeserver: 7 occurrences in 8 connect/disconnect cycles.
    //
    // `teardownSafeFetch` closes it at the only seam the SDK offers. The flag is
    // set here, before the abort, and cleared by the next connect().
    this.tearingDown = true;
    this.subscription?.unsubscribe();
    this.subscription = undefined;
    this.decryptedSubscription?.unsubscribe();
    this.decryptedSubscription = undefined;
    this.unsubscribeInvites?.();
    this.unsubscribeInvites = undefined;
    this.client?.stopClient();
    this.client = undefined;
    this.connected = false;
    this.inboundHandler = undefined;
    this.aliasCache.clear();
  }

  /**
   * Send `out`. With attachments, every image and file is checked and read first, then uploaded,
   * and only then are the events sent: the text (when there is any) as one message, followed by
   * one `m.image` or `m.file` per attachment, in order. The result carries the last event's id.
   * A refusal or a failed upload sends no event.
   *
   * In an encrypted room the attachments are encrypted before upload when `opts.encryption` is set,
   * and refused with `encrypted_room_unsupported` (no upload) when it is not.
   */
  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    if (hasAttachments(out)) return this.sendWithAttachments(out);
    return this.sendText(out);
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "outbound text is empty" } };
    }
    if (this.client === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MatrixAdapter.connect() not called" },
      };
    }
    try {
      const roomId = await this.aliasCache.resolve(this.client, out.channel.id);
      const refusal = this.refuseEncryptedRoom(roomId);
      if (refusal !== undefined) return refusal;
      const res = await this.sendHonouringFormat(roomId, out);
      return { ok: true, messageId: res.event_id };
    } catch (err) {
      return mapMatrixError(err);
    }
  }

  private async sendWithAttachments(out: OutboundMessage): Promise<SendResult> {
    const read = await readAttachments(out, this.fileUpload);
    if (!Array.isArray(read)) return read;
    const client = this.client;
    if (client === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MatrixAdapter.connect() not called" },
      };
    }
    if (client.sendMessage === undefined) {
      return {
        ok: false,
        error: {
          code: "attachments_unsupported",
          message: "matrix client has no sendMessage, so it cannot send an m.file or m.image event",
        },
      };
    }
    try {
      const roomId = await this.aliasCache.resolve(client, out.channel.id);
      const encrypt = await this.attachmentsNeedEncryption(roomId);
      if (typeof encrypt !== "boolean") return encrypt;
      const endpoint = this.mediaEndpoint();
      const contents: Record<string, unknown>[] = [];
      for (const attachment of read) {
        contents.push(await uploadAttachment(endpoint, attachment, encrypt));
      }
      let lastId: string | undefined;
      if (out.text.length > 0) lastId = (await this.sendHonouringFormat(roomId, out)).event_id;
      for (const content of contents) {
        lastId = (await client.sendMessage(roomId, content)).event_id;
      }
      return { ok: true, ...(lastId !== undefined ? { messageId: lastId } : {}) };
    } catch (err) {
      return mapMatrixError(err);
    }
  }

  /**
   * Whether the attachments for `roomId` must be encrypted, or the refusal when the room is
   * encrypted and this adapter does not encrypt. A room counts as encrypted when the room state
   * says so (`isRoomEncrypted`) or the crypto API does (`isEncryptionEnabledInRoom`): a plaintext
   * upload into an encrypted room cannot be taken back, so either is enough.
   */
  private async attachmentsNeedEncryption(roomId: string): Promise<boolean | SendResult> {
    const refusal = this.refuseEncryptedRoom(roomId);
    if (refusal !== undefined) return refusal;
    if (this.opts.encryption === undefined) return false;
    if (this.isEncrypted(roomId)) return true;
    const crypto = this.client?.getCrypto?.();
    return crypto === undefined ? false : await crypto.isEncryptionEnabledInRoom(roomId);
  }

  /**
   * Matrix edits through an `m.replace` event, so the capability holds from construction: it does
   * not depend on a connection or on which client is injected later.
   */
  override readonly supportsEdit = true;

  /**
   * Replace a message this bot sent with an `m.replace` event, and return the ORIGINAL event id.
   *
   * Returning the original id lets a second edit target the same message: clients apply the
   * newest replacement of the original, not a replacement of a replacement. There is no length
   * check, since Matrix has no splitter. An injected client without `sendMessage` cannot carry
   * the relation and answers `edit_unsupported`. The room resolves through the same alias cache
   * as `sendMessage`, so a `#alias` this adapter never resolved costs one lookup before the event.
   * Unlike `sendMessage`, a refused markup is not retried as plain text: one request, one answer.
   */
  override async editMessage(messageId: string, out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.editText(messageId, out);
  }

  private async editText(messageId: string, out: OutboundMessage): Promise<SendResult> {
    if (out.text.length === 0) {
      return { ok: false, error: { code: "empty_text", message: "outbound text is empty" } };
    }
    const client = this.client;
    if (client === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MatrixAdapter.connect() not called" },
      };
    }
    if (messageId.length === 0) {
      return { ok: false, error: { code: "invalid_message_id", message: "message id is empty" } };
    }
    if (client.sendMessage === undefined) {
      return {
        ok: false,
        error: {
          code: "edit_unsupported",
          message: "matrix client has no sendMessage, so it cannot send an m.replace event",
        },
      };
    }
    try {
      const roomId = await this.aliasCache.resolve(client, out.channel.id);
      const refusal = this.refuseEncryptedRoom(roomId);
      if (refusal !== undefined) return refusal;
      this.warnFormatUnsupported(out.format);
      await client.sendMessage(roomId, replaceContent(messageId, out));
    } catch (err) {
      return mapMatrixError(err);
    }
    return { ok: true, messageId };
  }

  /** Matrix expires a typing notice after its timeout; the runner renews it while the turn runs. */
  override async startTyping(channelId: string): Promise<void> {
    await this.setTyping(channelId, true);
  }

  override async stopTyping(channelId: string): Promise<void> {
    await this.setTyping(channelId, false);
  }

  private async setTyping(channelId: string, typing: boolean): Promise<void> {
    const client = this.client;
    if (channelId.length === 0 || client?.sendTyping === undefined) return;
    try {
      const roomId = await this.aliasCache.resolve(client, channelId);
      await client.sendTyping(roomId, typing, 10_000);
    } catch {
      /* cosmetic — swallow */
    }
  }

  override async react(channelId: string, messageId: string, emoji: string): Promise<SendResult> {
    if (channelId.length === 0 || messageId.length === 0 || emoji.length === 0) {
      return {
        ok: false,
        error: { code: "invalid_reaction", message: "room, event id and emoji are required" },
      };
    }
    const client = this.client;
    if (client === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "MatrixAdapter.connect() not called" },
      };
    }
    if (client.sendEvent === undefined) {
      return {
        ok: false,
        error: { code: "react_unsupported", message: "matrix client has no sendEvent" },
      };
    }
    try {
      const roomId = await this.aliasCache.resolve(client, channelId);
      await client.sendEvent(roomId, "m.reaction", {
        "m.relates_to": { rel_type: "m.annotation", event_id: messageId, key: emoji },
      });
    } catch (err) {
      return mapMatrixError(err);
    }
    return { ok: true, messageId };
  }

  /**
   * Send `out`, letting the caller's declared `format` decide the shape.
   *
   * Matrix carries markup in `formatted_body` and declares its type in `format`, whose only
   * value is `org.matrix.custom.html`. That declaration is a promise to every client that the
   * field IS HTML — so only `format: "html"` may use it.
   *
   * **`markdown` deliberately does not.** The first version of this method put the caller's
   * markdown into `formatted_body` and declared it HTML, which was worse than the bug it meant
   * to fix: `**bold**` still rendered as literal asterisks because markdown is not HTML, AND a
   * `<div>` anywhere in the text was parsed as a tag and dropped, so the reader received words
   * the sender never wrote and lost the ones they did. Caught in review; the test that
   * "proved" it was asserting the defect.
   *
   * So Matrix joins LINE, SMS and WhatsApp: it has no markdown mode, and the honest handling is
   * to say once that the declaration is being dropped rather than to fake it.
   *
   * Falls back to `sendTextMessage` when the client does not expose `sendMessage`: it is
   * optional on {@link MatrixSdkClient} because a consumer may inject a narrower double, and
   * losing the formatting is better than losing the message.
   *
   * @internal
   */
  private async sendHonouringFormat(
    roomId: string,
    out: OutboundMessage,
  ): Promise<{ event_id: string }> {
    const client = this.client as MatrixSdkClient;
    if (out.format !== "html" || client.sendMessage === undefined) {
      this.warnFormatUnsupported(out.format);
      return await client.sendTextMessage(roomId, out.text);
    }
    try {
      return await client.sendMessage(roomId, {
        msgtype: "m.text",
        body: out.text,
        format: "org.matrix.custom.html",
        formatted_body: out.text,
      });
    } catch (err) {
      // ADR-2: an undelivered message is worse than an unformatted one — the caller loses the
      // content and the user sees nothing, which is strictly worse than losing the markup.
      //
      // The discrimination is the whole guard. A bare `catch` would swallow an expired token as
      // a formatting problem and retry into the same 401, turning an actionable error into a
      // silent double failure. Only a request the server judged malformed is retried.
      if (!isMalformedRequest(err)) throw err;
      process.stderr.write(
        "[gateway-matrix] homeserver rejected the formatted body; retrying as plain text\n",
      );
      return await client.sendTextMessage(roomId, out.text);
    }
  }

  /** Whether the "no markdown mode here" warning has already been emitted. */
  private warnedAboutFormat = false;

  /**
   * Say, once, that a declared `markdown` has nowhere to go on this platform.
   *
   * Matrix's only markup type is HTML. A caller declaring `markdown` is asking for something
   * the protocol does not have, and putting the markdown in the HTML field would corrupt it.
   *
   * @internal
   */
  private warnFormatUnsupported(format: OutboundMessage["format"]): void {
    if (format === undefined || format === "plain" || format === "html") return;
    if (this.warnedAboutFormat) return;
    this.warnedAboutFormat = true;
    process.stderr.write(
      `[gateway-matrix] format="${format}" was declared, and Matrix has no markdown mode — ` +
        "its only markup type is HTML. Sending as plain text; this is logged once.\n",
    );
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    // EC-H replace, not stack.
    this.inboundHandler = handler;
    return () => {
      if (this.inboundHandler === handler) this.inboundHandler = undefined;
    };
  }

  /** Escape hatch (D421) — caller can drive matrix-js-sdk directly for advanced features. */
  getClient(): MatrixSdkClient | undefined {
    return this.client;
  }

  /** Used by tests to install a mock SDK client + flip connected flag. */
  _installClient(client: MatrixSdkClient): void {
    this.client = client;
    this.connected = true;
    this.attachSync();
  }

  private attachSync(): void {
    if (this.client === undefined) return;
    const client = this.client;
    const opts = {
      botUserId: this.opts.userId,
      freshnessWindowMs: this.opts.freshnessWindowMs ?? DEFAULT_FRESHNESS_MS,
    };
    const acceptInvite = this.opts.acceptInvite;
    if (acceptInvite !== undefined && client.joinRoom !== undefined) {
      this.unsubscribeInvites?.();
      this.unsubscribeInvites = subscribeToInvites(
        client as unknown as Parameters<typeof subscribeToInvites>[0],
        { botUserId: this.opts.userId, acceptInvite },
      );
    }
    const dispatch = (ev: MatrixEventLike, room: MatrixRoomLike): void => {
      void this.dispatchTimelineEvent(ev, room).catch((err: unknown) => {
        const m = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[gateway-matrix] dispatchTimelineEvent failed: ${m}\n`);
      });
    };
    this.subscription = subscribeToTimeline(client, dispatch, opts);
    if (this.opts.encryption !== undefined) {
      this.decryptedSubscription?.unsubscribe();
      this.decryptedSubscription = subscribeToDecryptedEvents(
        client as unknown as DecryptedEventSource,
        dispatch,
        (event, reason) => this.reportUndecryptable(event, reason, opts.freshnessWindowMs),
        opts,
      );
    }
  }

  /**
   * Say on stderr that a recent message could not be decrypted. History from before the bot's
   * device existed cannot be decrypted by design, so only events inside the freshness window are
   * reported, each once: the SDK retries a failed event and reports every attempt.
   */
  private reportUndecryptable(event: MatrixEventLike, reason: string, windowMs: number): void {
    if (event.getTs() < Date.now() - windowMs) return;
    const id = event.getId() ?? "?";
    if (this.reportedUndecryptable.has(id)) return;
    this.reportedUndecryptable.add(id);
    if (this.reportedUndecryptable.size > 1000) {
      this.reportedUndecryptable.delete(this.reportedUndecryptable.values().next().value as string);
    }
    process.stderr.write(
      `[gateway-matrix] could not decrypt event ${id} in room ${event.getRoomId() ?? "?"}: ${reason}\n`,
    );
  }

  private async dispatchTimelineEvent(event: MatrixEventLike, room: MatrixRoomLike): Promise<void> {
    if (this.opts.encryption === undefined && this.isEncrypted(room.roomId)) {
      this.warnEncryptedOnce(room.roomId);
      return;
    }
    const normalized = matrixEventToMessageEvent(event, room, this.mediaSource());
    if (normalized === undefined) return;
    if (!this.passesMentionGate(normalized)) return;
    if (this.inboundHandler === undefined) return;
    try {
      await this.inboundHandler(this.mark(normalized));
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[gateway-matrix] handler threw: ${m}\n`);
    }
  }

  /**
   * Whether an event may reach the handler: always for a DM or with `requireMention` off,
   * otherwise only when the content mentions the bot. Both `deliver()` and the sync path call it,
   * so the two entries cannot disagree.
   */
  private passesMentionGate(event: GatewayMessageEvent): boolean {
    if (event.channel.type === "dm" || !(this.opts.requireMention ?? true)) return true;
    return this.addressedOf(event);
  }

  /** The event with `addressed` set when the adapter can tell; a direct message is left unmarked. */
  private mark(event: GatewayMessageEvent): GatewayMessageEvent {
    if (event.channel.type === "dm") return event;
    const addressed = this.addressedOf(event);
    return addressed === undefined ? event : ({ ...event, addressed } as GatewayMessageEvent);
  }

  /** Where an inbound file is read from, and the most bytes one read takes. */
  private mediaSource(): MediaReadSource {
    return { endpoint: this.mediaEndpoint(), maxBytes: this.fileUpload.maxBytes };
  }

  /** Whether the content mentions the bot. */
  private addressedOf(event: GatewayMessageEvent): boolean {
    const botId = this.opts.userId;
    const raw = event.platform === "matrix" ? event.matrix.raw : undefined;
    const content = (raw as Partial<MatrixEventLike> | undefined)?.getContent?.();
    if (content === undefined) return event.text.includes(botId);
    const mentions = content["m.mentions"];
    if (mentions !== undefined) return mentions.user_ids?.includes(botId) ?? false;
    return (content.body ?? "").includes(botId) || (content.formatted_body ?? "").includes(botId);
  }

  /** `encrypted_room_unsupported` for an encrypted room when encryption is not configured. */
  private refuseEncryptedRoom(roomId: string): SendResult | undefined {
    if (this.opts.encryption !== undefined || !this.isEncrypted(roomId)) return undefined;
    this.warnEncryptedOnce(roomId);
    return {
      ok: false,
      error: {
        code: "encrypted_room_unsupported",
        message: `Matrix room ${roomId} is encrypted; set opts.encryption to talk in it`,
      },
    };
  }

  private isEncrypted(roomId: string): boolean {
    if (this.client === undefined) return false;
    if (this.client.isRoomEncrypted === undefined) return false;
    try {
      return this.client.isRoomEncrypted(roomId);
    } catch {
      return false;
    }
  }

  private warnEncryptedOnce(roomId: string): void {
    if (this.warnedEncrypted.has(roomId)) return;
    this.warnedEncrypted.add(roomId);
    process.stderr.write(
      `[gateway-matrix] room ${roomId} is end-to-end encrypted; skipping it (set opts.encryption to talk in it)\n`,
    );
  }

  /**
   * Deliver an event that arrived out of band — the ingest `onInbound` had no counterpart for (#83).
   *
   * The mention gate runs first, as on the sync path: an event it drops answers `"ok"`, with or
   * without a handler subscribed. `runHandler` owns the containment: a handler is user code, its
   * throw is named as the handler's failure rather than the platform's, and delivery continues.
   */
  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    if (!this.passesMentionGate(event)) return "ok";
    return this.runHandler(this.inboundHandler, this.mark(event));
  }
}

/**
 * Narrow abort detection. `DOMException.ABORT_ERR` is 20; the message check
 * covers runtimes that report the abort without the standard name or code.
 */
function isAbortError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown };
  if (e.name === "AbortError") return true;
  if (e.code === 20) return true;
  return typeof e.message === "string" && /aborted/i.test(e.message);
}

interface ClientConfig {
  baseUrl: string;
  accessToken: string;
  userId: string;
  deviceId?: string;
  fetchFn?: typeof globalThis.fetch;
}

type ClientFactory = (cfg: ClientConfig) => MatrixSdkClient;

interface MatrixRestError {
  httpStatus?: number;
  errcode?: string;
  message?: string;
  name?: string;
}

/**
 * Did the homeserver judge the REQUEST malformed, as opposed to refusing the sender?
 *
 * Narrow by construction: a 400 with `M_BAD_JSON` or `M_INVALID_PARAM` is the server saying it
 * could not parse what it was given. A 401, 403 or 429 is about who is asking or how often,
 * and retrying those without markup would fail identically while reporting the wrong cause.
 */
function isMalformedRequest(err: unknown): boolean {
  const e = err as MatrixRestError;
  if (e.httpStatus !== 400) return false;
  return e.errcode === "M_BAD_JSON" || e.errcode === "M_INVALID_PARAM";
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: error mapping ladder is exhaustive — each branch maps one Matrix errcode/HTTP status to one canonical code; splitting hurts traceability.
function mapMatrixError(err: unknown): SendResult {
  const e = err as MatrixRestError;
  const status = e.httpStatus ?? 0;
  if (status === 413 || e.errcode === "M_TOO_LARGE") {
    return {
      ok: false,
      error: {
        code: "attachment_too_large",
        message: e.message ?? "Matrix homeserver refused the upload as too large",
        ...(e.errcode !== undefined ? { platformCode: e.errcode } : {}),
      },
    };
  }
  if (err instanceof MatrixMediaError && err.httpStatus === undefined) {
    return { ok: false, error: { code: "network_error", message: e.message ?? "no answer" } };
  }
  if (status === 429 || e.errcode === "M_LIMIT_EXCEEDED") {
    return { ok: false, error: { code: "rate_limit", message: e.message ?? "Matrix rate limit" } };
  }
  if (status === 401 || status === 403 || e.errcode === "M_FORBIDDEN") {
    return {
      ok: false,
      error: { code: "permission_denied", message: e.message ?? "Matrix permission error" },
    };
  }
  if (status === 404 || e.errcode === "M_NOT_FOUND") {
    return {
      ok: false,
      error: { code: "not_found", message: e.message ?? "Matrix resource not found" },
    };
  }
  return {
    ok: false,
    error: {
      code: "send_failed",
      message: e.message ?? (err instanceof Error ? err.message : String(err)),
    },
  };
}

/**
 * A failure a retry cannot fix: a `ConfigurationError`, or the homeserver refusing the credential
 * (a 401, a 403 or `M_UNKNOWN_TOKEN`).
 */
function isFinalConnectFailure(err: unknown): boolean {
  if (err instanceof ConfigurationError) return true;
  const rest = err as MatrixRestError | null;
  return (
    rest?.httpStatus === 401 || rest?.httpStatus === 403 || rest?.errcode === "M_UNKNOWN_TOKEN"
  );
}
