/**
 * Options and wire shapes of `QQAdapter`.
 *
 * @public
 */

/** A `fetch`-shaped function; the adapter's only network seam. @public */
export type QQFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  status: number;
  text(): Promise<string>;
  /** Optional; read for `Retry-After` on a failed send. */
  headers?: { get(name: string): string | null };
}>;

/** Credentials and seams for `QQAdapter`. @public */
export interface QQAdapterOptions {
  /**
   * The bot's AppID (public, like a username).
   *
   * @platform-term AppID (QQ Bot)
   * @issued-at q.qq.com, the bot's Development settings page
   */
  readonly appId: string;
  /**
   * The bot's AppSecret; exchanged for a short-lived access token and the seed of the webhook
   * signing key.
   *
   * @platform-term AppSecret (QQ Bot)
   * @issued-at q.qq.com, the bot's Development settings page
   */
  readonly appSecret: string;
  /** Override the API base, `https://api.sgroup.qq.com`. */
  readonly apiBase?: string;
  /** Override the token endpoint, `https://bots.qq.com/app/getAppAccessToken`. */
  readonly tokenUrl?: string;
  /** Test seam; defaults to global `fetch`. */
  readonly fetch?: QQFetch;
  /**
   * The `fetch` a voice attachment is downloaded with, answering a real `Response`. Defaults to
   * the global `fetch`; a test seam, or a proxy-aware `fetch`.
   */
  readonly mediaFetch?: QQMediaFetch;
}

/** The `fetch` an inbound voice attachment is read with. @public */
export type QQMediaFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/**
 * One attachment of an inbound message (MessageAttachment), narrowed to what the audio read uses.
 *
 * @public
 */
export interface QQAttachment {
  /** The download URL. */
  readonly url?: string;
  readonly filename?: string;
  /** The size in bytes of the file at `url`. */
  readonly size?: number;
  /** `voice` for a voice message, else a MIME type such as `image/png`, or `file`. */
  readonly content_type?: string;
  /** Voice only: the recording converted from SILK to WAV. */
  readonly voice_wav_url?: string;
  /** Voice only: QQ's own transcript, for reference. */
  readonly asr_refer_text?: string;
}

/** The body of a webhook callback. @public */
export interface QQWebhookPayload {
  readonly id?: string;
  /** 0 = dispatch, 13 = callback URL validation. */
  readonly op?: number;
  /** The event name when `op` is 0, e.g. `C2C_MESSAGE_CREATE`. */
  readonly t?: string;
  readonly d?: {
    readonly id?: string;
    readonly content?: string;
    readonly timestamp?: string;
    readonly author?: { readonly user_openid?: string };
    /** Images, files, voice messages (row H-2). */
    readonly attachments?: ReadonlyArray<QQAttachment>;
    readonly plain_token?: string;
    readonly event_ts?: string;
  };
}
