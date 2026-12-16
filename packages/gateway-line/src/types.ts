/**
 * Public option types + internal LINE webhook event shapes.
 *
 * Only the subset we actually read from `@line/bot-sdk` is declared
 * here; we keep peer-dep types out of the public surface so consumers
 * can install the LINE SDK at any compatible version.
 *
 * @public
 */

export interface LineAdapterOptions {
  /**
   * The LINE channel secret, used to verify the `x-line-signature` header on inbound webhooks.
   *
   * @platform-term LINE calls this a **channel secret** — its own word, and distinct from the
   * channel access token above: this one signs, that one authenticates.
   * @issued-at The LINE Developers Console, on the channel's Basic settings tab.
   */
  readonly channelSecret: string;
  /**
   * The LINE channel's long-lived access token.
   *
   * @platform-term LINE calls this a **channel access token** — the same word `@line/bot-sdk` uses
   * for this field, so the name here is theirs and not ours.
   * @issued-at The LINE Developers Console, under the channel's Messaging API tab.
   */
  readonly channelAccessToken: string;
  /**
   * Bot's own LINE user id (`Uxxx...`). When set + `requireMention: true`,
   * the adapter checks `botUserId in event.message.mention.mentionees`.
   * When unset, the mention guard is disabled.
   */
  readonly botUserId?: string;
  /** Default `true`. Set `false` to bypass mention enforcement. */
  readonly requireMention?: boolean;
  /**
   * Test seam — inject a client instead of building one from the SDK.
   *
   * Mirrors `__imapFactory` in gateway-email and `__clientFactory` in
   * gateway-matrix. Without it `connect()` cannot be unit-tested at all: it
   * loads the real SDK and calls the real API, so a "unit" test would depend on
   * the network and on a live credential.
   *
   * @internal
   */
  readonly __clientFactory?: () => unknown;
  /**
   * Test seam: the `fetch` an inbound audio message is read with. Default: the global `fetch`.
   *
   * @internal
   */
  readonly __fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/**
 * LINE webhook source object (subset). The 3 source types from the API:
 * `user` (1:1), `group` (multi-user persistent), `room` (multi-user ephemeral).
 *
 * @public
 */
export interface LineSource {
  readonly type: "user" | "group" | "room" | (string & {});
  readonly userId?: string;
  readonly groupId?: string;
  readonly roomId?: string;
}

/**
 * LINE webhook event (subset we read). Real events from `@line/bot-sdk`
 * carry more fields (`timestamp`, `webhookEventId`, etc.) — preserved
 * via `event.line.raw`.
 *
 * @public
 */
export interface LineWebhookEvent {
  readonly type:
    | "message"
    | "follow"
    | "unfollow"
    | "join"
    | "leave"
    | "postback"
    | "beacon"
    | "accountLink"
    | "things"
    | (string & {});
  readonly timestamp?: number;
  readonly source?: LineSource;
  readonly replyToken?: string;
  readonly message?: LineMessage;
  readonly webhookEventId?: string;
}

/**
 * Minimal LINE message shape: text, plus the fields of an audio message (row H-2).
 *
 * @public
 */
export interface LineMessage {
  readonly type: "text" | "image" | "audio" | "video" | "sticker" | "location" | (string & {});
  readonly id?: string;
  readonly text?: string;
  /** Present when the text mentions someone. */
  readonly mention?: {
    readonly mentionees: ReadonlyArray<{
      readonly index: number;
      readonly length: number;
      /** `user`, or `all` for the whole group. */
      readonly type?: "user" | "all" | (string & {});
      /** Absent for `all`, and for a user who did not consent to share their profile. */
      readonly userId?: string;
    }>;
  };
  /** Audio, video: the length in milliseconds; LINE does not always include it. */
  readonly duration?: number;
  /** Image, audio, video: where the content is hosted. */
  readonly contentProvider?: {
    /** `line` for content a LINE user sent, `external` for content hosted elsewhere. */
    readonly type: "line" | "external" | (string & {});
    /** The content's URL; only present when `type` is `external`. */
    readonly originalContentUrl?: string;
  };
}

/** Webhook request envelope `{ destination, events: [...] }`. */
export interface LineWebhookEnvelope {
  readonly destination?: string;
  readonly events: ReadonlyArray<LineWebhookEvent>;
}
