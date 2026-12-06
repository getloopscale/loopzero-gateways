/**
 * An inbound WeChat voice message as `event.audio` (row H-2).
 *
 * The webhook XML is the documented voice message example, "Receiving standard messages"
 * (https://developers.weixin.qq.com/doc/service/en/guide/product/message/Receiving_standard_messages.html,
 * read 2026-12-03), with `Format` set to `amr` and `MsgDataId`, `Idx` and `MediaId16K` left out.
 * The bytes come from "Get Temporary Media",
 * `GET https://api.weixin.qq.com/cgi-bin/media/get?access_token=ACCESS_TOKEN&media_id=MEDIA_ID`
 * (https://developers.weixin.qq.com/doc/service/api/material/temporary/api_getmedia.html, read
 * 2026-12-03), whose documented error example is `{"errcode":40007,"errmsg":"invalid media_id"}`.
 * Both are answered in-process here.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { fakeFetch, okAnswer } from "../../../shared/weixin-adapter-cases.js";
import { computeWeChatSignature, WeChatAdapter, type WeChatAdapterOptions } from "../src/index.js";

const SERVER_TOKEN = "tok";
const AMR = new TextEncoder().encode("#!AMR\n\u0001\u0002\u0003");

/** Shaped from the documented voice message XML. */
const VOICE_XML = `<xml><ToUserName><![CDATA[toUser]]></ToUserName><FromUserName><![CDATA[fromUser]]></FromUserName><CreateTime>1357290913</CreateTime><MsgType><![CDATA[voice]]></MsgType><MediaId><![CDATA[media_id]]></MediaId><Format><![CDATA[amr]]></Format><MsgId>1234567890123456</MsgId></xml>`;

/** Shaped from the documented image message XML: a message this adapter still skips. */
const IMAGE_XML = `<xml><ToUserName><![CDATA[toUser]]></ToUserName><FromUserName><![CDATA[fromUser]]></FromUserName><CreateTime>1348831860</CreateTime><MsgType><![CDATA[image]]></MsgType><PicUrl><![CDATA[this is a url]]></PicUrl><MediaId><![CDATA[media_id]]></MediaId><MsgId>1234567890123456</MsgId></xml>`;

let nonceCount = 0;

function query() {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `voice${++nonceCount}`;
  return { timestamp: ts, nonce, signature: computeWeChatSignature(SERVER_TOKEN, ts, nonce) };
}

/** A connected adapter whose media call answers `media`, and the events it received. */
async function connected(
  media: () => Response = () =>
    new Response(AMR as Uint8Array<ArrayBuffer>, { headers: { "content-type": "audio/amr" } }),
) {
  const mediaUrls: string[] = [];
  const mediaFetch: WeChatAdapterOptions["mediaFetch"] = async (url) => {
    mediaUrls.push(url);
    return media();
  };
  const adapter = new WeChatAdapter({
    appId: "wx1",
    appSecret: "sec",
    token: SERVER_TOKEN,
    fetch: fakeFetch(okAnswer("/cgi-bin/token")).fetch,
    mediaFetch,
  });
  await adapter.connect();
  const received: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    received.push(event);
  });
  return { adapter, received, mediaUrls };
}

describe("an inbound WeChat voice message", () => {
  it("reaches the handler with empty text and event.audio, nothing downloaded yet", async () => {
    const { adapter, received, mediaUrls } = await connected();

    const answer = await adapter.handleWebhook(query(), VOICE_XML);

    expect(answer.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("");
    expect(received[0]?.audio).toMatchObject({ mediaType: "audio/amr", durationSeconds: 0 });
    expect(mediaUrls).toEqual([]);
  });

  it("reads the bytes from cgi-bin/media/get with the access token and the MediaId", async () => {
    const { adapter, received, mediaUrls } = await connected();
    await adapter.handleWebhook(query(), VOICE_XML);

    expect(await received[0]?.audio?.read()).toEqual(AMR);

    expect(mediaUrls).toEqual([
      "https://api.weixin.qq.com/cgi-bin/media/get?access_token=AT&media_id=media_id",
    ]);
  });

  it("rejects the documented error body with media_error_40007, never naming the token", async () => {
    const { adapter, received } = await connected(
      () =>
        new Response(JSON.stringify({ errcode: 40007, errmsg: "invalid media_id" }), {
          headers: { "content-type": "application/json" },
        }),
    );
    await adapter.handleWebhook(query(), VOICE_XML);

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("media_error_40007");
    expect((error as Error).message).not.toContain("access_token");
  });

  it("rejects a voice file whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { adapter, received } = await connected(
      () =>
        new Response(big as Uint8Array<ArrayBuffer>, { headers: { "content-type": "audio/amr" } }),
    );
    await adapter.handleWebhook(query(), VOICE_XML);

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("still acknowledges an image message without dispatching it", async () => {
    const { adapter, received } = await connected();

    const answer = await adapter.handleWebhook(query(), IMAGE_XML);

    expect(answer).toMatchObject({ status: 200, body: "success" });
    expect(received).toEqual([]);
  });
});
