/**
 * Options and wire shapes of `WeChatAdapter`.
 *
 * @public
 */

import type { WeixinFetch, WeixinMediaFetch } from "loopzero-gateway";

/** A `fetch`-shaped function; the adapter's only network seam. @public */
export type WeChatFetch = WeixinFetch;

/** Credentials and seams for `WeChatAdapter`. @public */
export interface WeChatAdapterOptions {
  /**
   * The Official Account AppID (public, like a username).
   *
   * @platform-term AppID (WeChat Official Account)
   * @issued-at the WeChat Official Accounts Platform (mp.weixin.qq.com), Settings and Development, Basic Configuration
   */
  readonly appId: string;
  /**
   * The Official Account AppSecret; exchanged for a short-lived access token.
   *
   * @platform-term AppSecret (WeChat Official Account)
   * @issued-at the WeChat Official Accounts Platform (mp.weixin.qq.com), Settings and Development, Basic Configuration
   */
  readonly appSecret: string;
  /**
   * The server-URL verification token you chose; signs each webhook request and is used only to
   * verify it.
   *
   * @platform-term Token (WeChat Official Account server configuration)
   * @issued-at the WeChat Official Accounts Platform (mp.weixin.qq.com), Settings and Development, Basic Configuration, Server Configuration
   */
  readonly token: string;
  /** Override the API base, `https://api.weixin.qq.com`. */
  readonly apiBase?: string;
  /**
   * The `fetch` a voice message's bytes are read with, answering a real `Response`. Defaults to
   * the global `fetch`; a test seam, or a proxy-aware `fetch`.
   */
  readonly mediaFetch?: WeixinMediaFetch;
  /** Test seam; defaults to global `fetch`. */
  readonly fetch?: WeChatFetch;
}
