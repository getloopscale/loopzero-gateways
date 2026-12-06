/**
 * The slice of the X API v2 this adapter uses: the OAuth 2.0 refresh, reading mentions and
 * tweets, uploading media, and posting a reply.
 */

import { createTokenCache, type TokenCache } from "loopzero-gateway";

import type { XAdapterOptions, XFetch, XTweet, XUser } from "./types.js";

const DEFAULT_BASE = "https://api.x.com";
const REQUEST_TIMEOUT_MS = 30_000;

const TWEET_FIELDS = "author_id,conversation_id,created_at,referenced_tweets,text";
const EXPANSIONS = "author_id,referenced_tweets.id,referenced_tweets.id.author_id";

const defaultFetch: XFetch = async (url, init) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return { status: res.status, text: () => res.text(), headers: res.headers };
};

/** A page of tweets with the objects they expand. */
export interface XPage {
  readonly tweets: readonly XTweet[];
  readonly included: ReadonlyMap<string, XTweet>;
  readonly users: ReadonlyMap<string, XUser>;
  readonly newestId: string | undefined;
}

interface Body {
  data?: unknown;
  includes?: { tweets?: XTweet[]; users?: XUser[] };
  meta?: { newest_id?: string };
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  title?: string;
  detail?: string;
  error?: string;
  error_description?: string;
  errors?: { message?: string; code?: string | number }[];
}

/** An error answer from X, with its HTTP status. */
export class XApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The raw `Retry-After` header, when X sent one. */
    readonly retryAfter?: string,
    /** The error code in X's body, when it carried one. */
    readonly platformCode?: string,
  ) {
    super(message);
  }
}

/** The request itself failed: the fetch rejected, so X gave no answer. */
export class XNetworkError extends Error {}

/** X took the upload but its processing failed, or did not end in time; the media cannot be posted. */
export class XMediaProcessingError extends Error {
  override readonly name = "XMediaProcessingError";
  constructor(
    /** The media id X issued at initialize. */
    readonly mediaId: string,
    message: string,
  ) {
    super(message);
  }
}

/** The `media_category` values this adapter uploads with (X: Initialize Media Upload). */
export type XMediaCategory = "tweet_image" | "tweet_gif" | "tweet_video";

/**
 * The `data` of X's Initialize, Finalize and Get Media Upload Status answers, as far as this adapter
 * reads it (X API v2 reference, `InitializeMediaUploadResponseData`,
 * `FinalizeMediaUploadResponseData`, `GetMediaUploadStatusResponseData`).
 */
export interface XMediaUploadData {
  readonly id: string;
  readonly media_key?: string;
  readonly size?: number;
  readonly expires_after_secs?: number;
  readonly processing_info?: XMediaProcessingInfo;
}

/** `processing_info`: present while X processes a GIF or a video. */
export interface XMediaProcessingInfo {
  /** `pending`, `in_progress`, `succeeded` or `failed`. */
  readonly state: string;
  /** Seconds to wait before asking again. */
  readonly check_after_secs?: number;
  readonly progress_percent?: number;
}

/**
 * The bytes of one appended segment. X asks for segments of at most 5 MB (8 MB server maximum); 4 MiB
 * of raw bytes, base64 encoded in a JSON body, stays under both.
 */
export const MEDIA_CHUNK_BYTES = 4 * 1024 * 1024;

/** How long a send waits for X to finish processing one GIF or video before giving up. */
const MEDIA_PROCESSING_MAX_WAIT_MS = 5 * 60 * 1000;

function bodyCode(body: Body | undefined): string | undefined {
  const code = body?.error ?? body?.errors?.[0]?.code;
  return code === undefined ? undefined : String(code);
}

function failure(
  res: { status: number; body: Body | undefined; retryAfter?: string },
  why?: string,
) {
  return new XApiError(
    res.status,
    why ?? describe(res.status, res.body),
    res.retryAfter,
    bodyCode(res.body),
  );
}

function describe(status: number, body: Body | undefined): string {
  const why =
    body?.detail ??
    body?.error_description ??
    body?.errors?.[0]?.message ??
    body?.title ??
    body?.error ??
    "no detail";
  return `X answered HTTP ${status}: ${why}`;
}

/** Calls the X API for one bot account. */
export class XApi {
  private readonly doFetch: XFetch;
  private readonly base: string;
  private readonly tokens: TokenCache;
  private refreshToken: string;
  private storedLoaded = false;
  /** A rotated token the store has not accepted yet; retried before any further call. */
  private unsaved: string | undefined;
  /** Tail of the chain that serialises credential store writes. */
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly opts: XAdapterOptions,
    now: () => number,
  ) {
    this.doFetch = opts.fetch ?? defaultFetch;
    this.base = opts.apiBase ?? DEFAULT_BASE;
    this.refreshToken = opts.refreshToken;
    this.tokens = createTokenCache({ fetchToken: () => this.doRefresh(), now });
  }

  /** Exchange the refresh token for an access token, and keep the rotated refresh token. Concurrent callers share one request. */
  refresh(): Promise<string> {
    return this.tokens.get({ force: true });
  }

  private get credentialKey(): string {
    return this.opts.credentialKey ?? `x-refresh-token:${this.opts.userId}`;
  }

  /** The saved refresh token, when there is one, wins over the configured one. Read once. */
  private async loadStored(): Promise<void> {
    const store = this.opts.credentialStore;
    if (store === undefined || this.storedLoaded) return;
    const stored = await store.get(this.credentialKey);
    this.storedLoaded = true;
    if (stored !== undefined) this.refreshToken = stored;
  }

  private async persist(token: string): Promise<void> {
    this.refreshToken = token;
    this.unsaved = this.opts.credentialStore === undefined ? undefined : token;
    try {
      await this.retryUnsaved();
    } finally {
      await this.opts.onRefreshToken?.(token);
    }
  }

  /**
   * Write the unsaved token. Every store write goes through one chain, so writes happen in order,
   * and a write of a token that a newer rotation replaced is dropped.
   */
  private retryUnsaved(): Promise<void> {
    const token = this.unsaved;
    if (token === undefined) return Promise.resolve();
    const job = this.writes.then(async () => {
      if (this.unsaved !== token) return;
      await this.opts.credentialStore?.set(this.credentialKey, token);
      if (this.unsaved === token) this.unsaved = undefined;
    });
    this.writes = job.catch(() => {});
    return job;
  }

  private async doRefresh(): Promise<{ value: string; expiresInS?: number }> {
    await this.loadStored();
    await this.retryUnsaved();
    const basic = Buffer.from(`${this.opts.clientId}:${this.opts.clientSecret}`).toString("base64");
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: this.refreshToken,
      client_id: this.opts.clientId,
    });
    const res = await this.request(
      "POST",
      "/2/oauth2/token",
      {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      form.toString(),
    );
    const { body } = res;
    if (res.status !== 200 || !body?.access_token) throw failure(res);
    if (body.refresh_token && body.refresh_token !== this.refreshToken) {
      await this.persist(body.refresh_token);
    }
    return { value: body.access_token, expiresInS: body.expires_in };
  }

  private async userToken(): Promise<string> {
    await this.retryUnsaved();
    return this.tokens.get();
  }

  /** Mentions of the bot newer than `sinceId`, oldest first. */
  async mentions(sinceId: string | undefined, maxResults: number): Promise<XPage> {
    const q = new URLSearchParams({
      max_results: String(maxResults),
      "tweet.fields": TWEET_FIELDS,
      expansions: EXPANSIONS,
      "user.fields": "username",
    });
    if (sinceId !== undefined) q.set("since_id", sinceId);
    const token = this.opts.bearerToken ?? (await this.userToken());
    const page = await this.get(`/2/users/${this.opts.userId}/mentions?${q}`, token);
    return { ...page, tweets: [...page.tweets].reverse() };
  }

  /** One tweet with its author, or `undefined` when X has no such visible tweet. */
  async tweet(
    id: string,
  ): Promise<{ tweet: XTweet; users: ReadonlyMap<string, XUser> } | undefined> {
    const q = new URLSearchParams({
      "tweet.fields": TWEET_FIELDS,
      expansions: "author_id",
      "user.fields": "username",
    });
    const token = this.opts.bearerToken ?? (await this.userToken());
    try {
      const page = await this.get(`/2/tweets/${encodeURIComponent(id)}?${q}`, token);
      const tweet = page.tweets[0];
      return tweet === undefined ? undefined : { tweet, users: page.users };
    } catch (err) {
      if (err instanceof XApiError && (err.status === 403 || err.status === 404)) return undefined;
      throw err;
    }
  }

  /**
   * Post `text` as a public reply to `inReplyTo`, with `mediaIds` attached when given; returns the
   * new tweet's id. Empty `text` is left out of the body, which X accepts for a post with media.
   */
  async reply(text: string, inReplyTo: string, mediaIds: readonly string[] = []): Promise<string> {
    const res = await this.userRequest(
      "POST",
      "/2/tweets",
      JSON.stringify({
        ...(text === "" ? {} : { text }),
        reply: { in_reply_to_tweet_id: inReplyTo },
        ...(mediaIds.length === 0 ? {} : { media: { media_ids: [...mediaIds] } }),
      }),
    );
    const data = res.body?.data as { id?: string } | undefined;
    if (res.status < 200 || res.status >= 300 || !data?.id) {
      throw failure(res);
    }
    return data.id;
  }

  /**
   * Upload `bytes` through X's chunked media upload (initialize, append, finalize, then status
   * until processing ends) and return the media id a post attaches. Every step uses the account's
   * user token: an app-only bearer token cannot upload, and the token needs the `media.write`
   * scope. Throws `XApiError` for an HTTP refusal and `XMediaProcessingError` when X reports the
   * processing failed or it does not end within `maxWaitMs`.
   */
  async uploadMedia(
    bytes: Uint8Array,
    mediaType: string,
    mediaCategory: XMediaCategory,
    wait: (ms: number) => Promise<void>,
    maxWaitMs: number = MEDIA_PROCESSING_MAX_WAIT_MS,
  ): Promise<string> {
    const id = await this.initializeUpload(bytes.length, mediaType, mediaCategory);
    const path = `/2/media/upload/${encodeURIComponent(id)}`;
    await this.appendSegments(path, bytes);
    const finalize = await this.userRequest("POST", `${path}/finalize`);
    if (finalize.status < 200 || finalize.status >= 300) throw failure(finalize);
    const info = (finalize.body?.data as XMediaUploadData | undefined)?.processing_info;
    await this.awaitProcessing(id, info, wait, maxWaitMs);
    return id;
  }

  /** `POST /2/media/upload/initialize`: the upload session's media id. */
  private async initializeUpload(
    totalBytes: number,
    mediaType: string,
    mediaCategory: XMediaCategory,
  ): Promise<string> {
    const init = await this.userRequest(
      "POST",
      "/2/media/upload/initialize",
      JSON.stringify({
        media_type: mediaType,
        total_bytes: totalBytes,
        media_category: mediaCategory,
      }),
    );
    const id = (init.body?.data as XMediaUploadData | undefined)?.id;
    if (init.status < 200 || init.status >= 300 || typeof id !== "string") throw failure(init);
    return id;
  }

  /** `POST <path>/append` once per segment of at most `MEDIA_CHUNK_BYTES`, indexed from 0. */
  private async appendSegments(path: string, bytes: Uint8Array): Promise<void> {
    for (let offset = 0, segment = 0; offset < bytes.length; offset += MEDIA_CHUNK_BYTES) {
      const chunk = bytes.subarray(offset, offset + MEDIA_CHUNK_BYTES);
      const append = await this.userRequest(
        "POST",
        `${path}/append`,
        JSON.stringify({ segment_index: segment, media: Buffer.from(chunk).toString("base64") }),
      );
      if (append.status < 200 || append.status >= 300) throw failure(append);
      segment += 1;
    }
  }

  /**
   * Ask for the status every `check_after_secs` until processing succeeds. No `processing_info`
   * means the media is ready. `failed`, or a wait past `maxWaitMs`, throws `XMediaProcessingError`.
   */
  private async awaitProcessing(
    id: string,
    first: XMediaProcessingInfo | undefined,
    wait: (ms: number) => Promise<void>,
    maxWaitMs: number,
  ): Promise<void> {
    let info = first;
    let waited = 0;
    while (info !== undefined && info.state !== "succeeded") {
      if (info.state === "failed") {
        throw new XMediaProcessingError(id, `X failed to process media ${id}`);
      }
      const delay = Math.max(1, info.check_after_secs ?? 1) * 1000;
      if (waited + delay > maxWaitMs) {
        throw new XMediaProcessingError(
          id,
          `X was still processing media ${id} after ${Math.round(waited / 1000)} s`,
        );
      }
      await wait(delay);
      waited += delay;
      const q = new URLSearchParams({ command: "STATUS", media_id: id });
      const status = await this.userRequest("GET", `/2/media/upload?${q}`);
      if (status.status !== 200) throw failure(status);
      info = (status.body?.data as XMediaUploadData | undefined)?.processing_info;
    }
  }

  /** One request with the account's user token, retried once with a refreshed token on 401. */
  private async userRequest(
    method: string,
    path: string,
    body?: string,
  ): Promise<{ status: number; body: Body | undefined; retryAfter?: string }> {
    const send = async (token: string) =>
      this.request(
        method,
        path,
        {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body,
      );
    const res = await send(await this.userToken());
    return res.status === 401 ? send(await this.refresh()) : res;
  }

  private async get(path: string, token: string): Promise<XPage> {
    const res = await this.request("GET", path, { Authorization: `Bearer ${token}` });
    const { status, body } = res;
    if (status !== 200 || body === undefined) throw failure(res);
    const data = body.data;
    if (data !== undefined && (typeof data !== "object" || data === null)) {
      throw new XApiError(status, "X answered a malformed body");
    }
    const tweets = (Array.isArray(data) ? data : data === undefined ? [] : [data]) as XTweet[];
    return {
      tweets,
      included: new Map((body.includes?.tweets ?? []).map((t) => [t.id, t])),
      users: new Map((body.includes?.users ?? []).map((u) => [u.id, u])),
      newestId: body.meta?.newest_id,
    };
  }

  private async request(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<{ status: number; body: Body | undefined; retryAfter?: string }> {
    let status: number;
    let text: string;
    let retryAfter: string | undefined;
    try {
      const res = await this.doFetch(this.base + path, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      status = res.status;
      retryAfter = res.headers?.get("retry-after") ?? undefined;
      text = await res.text();
    } catch (err) {
      throw new XNetworkError(err instanceof Error ? err.message : String(err));
    }
    const meta = retryAfter === undefined ? {} : { retryAfter };
    try {
      return { status, body: JSON.parse(text) as Body, ...meta };
    } catch {
      return { status, body: undefined, ...meta };
    }
  }
}
