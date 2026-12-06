/**
 * An inbound WeCom voice message as `event.audio` (row H-2).
 *
 * The decrypted callback XML is the documented voice message example, "接收普通消息" (receive
 * messages), voice (https://developer.work.weixin.qq.com/document/path/90239, read 2026-12-03),
 * with `Format` set to `amr`. The bytes come from "获取临时素材" (get temporary media),
 * `GET https://qyapi.weixin.qq.com/cgi-bin/media/get?access_token=ACCESS_TOKEN&media_id=MEDIA_ID`
 * (https://developer.work.weixin.qq.com/document/path/90254, read 2026-12-03), whose documented
 * error answer is `{"errcode":40007,"errmsg":"invalid media_id"}`. Both are answered in-process.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { fakeFetch, okAnswer } from "../../../shared/weixin-adapter-cases.js";
import {
  computeWeComSignature,
  encryptWeCom,
  WeComAdapter,
  type WeComAdapterOptions,
} from "../src/index.js";

const SERVER_TOKEN = "tok";
const AES = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const CORP = "ww1";
const AMR = new TextEncoder().encode("#!AMR\n\u0001\u0002\u0003");

/** Shaped from the documented voice message XML. */
const VOICE_XML = `<xml><ToUserName><![CDATA[ww1]]></ToUserName><FromUserName><![CDATA[fromUser]]></FromUserName><CreateTime>1357290913</CreateTime><MsgType><![CDATA[voice]]></MsgType><MediaId><![CDATA[media_id]]></MediaId><Format><![CDATA[amr]]></Format><MsgId>1234567890123456</MsgId><AgentID>1</AgentID></xml>`;

/** Shaped from the documented video message XML: a message this adapter still skips. */
const VIDEO_XML = `<xml><ToUserName><![CDATA[ww1]]></ToUserName><FromUserName><![CDATA[fromUser]]></FromUserName><CreateTime>1357290913</CreateTime><MsgType><![CDATA[video]]></MsgType><MediaId><![CDATA[media_id]]></MediaId><ThumbMediaId><![CDATA[thumb_media_id]]></ThumbMediaId><MsgId>1234567890123457</MsgId><AgentID>1</AgentID></xml>`;

/** The encrypted callback for `plain`, with its signed query. */
function post(plain: string) {
  const encrypted = encryptWeCom(AES, plain, CORP);
  const timestamp = "1700000000";
  const nonce = "n1";
  return {
    query: {
      timestamp,
      nonce,
      msg_signature: computeWeComSignature(SERVER_TOKEN, timestamp, nonce, encrypted),
    },
    body: `<xml><ToUserName><![CDATA[ww1]]></ToUserName><Encrypt><![CDATA[${encrypted}]]></Encrypt><AgentID><![CDATA[1]]></AgentID></xml>`,
  };
}

/** A connected adapter whose media call answers `media`, and the events it received. */
async function connected(
  media: () => Response = () =>
    new Response(AMR as Uint8Array<ArrayBuffer>, { headers: { "content-type": "audio/amr" } }),
) {
  const mediaUrls: string[] = [];
  const mediaFetch: WeComAdapterOptions["mediaFetch"] = async (url) => {
    mediaUrls.push(url);
    return media();
  };
  const adapter = new WeComAdapter({
    corpId: CORP,
    corpSecret: "sec",
    agentId: 1,
    token: SERVER_TOKEN,
    encodingAesKey: AES,
    fetch: fakeFetch(okAnswer("/cgi-bin/gettoken")).fetch,
    mediaFetch,
  });
  await adapter.connect();
  const received: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    received.push(event);
  });
  return { adapter, received, mediaUrls };
}

async function deliver(adapter: WeComAdapter, plain: string) {
  const { query, body } = post(plain);
  return adapter.handleWebhook(query, body);
}

describe("an inbound WeCom voice message", () => {
  it("reaches the handler with empty text and event.audio, nothing downloaded yet", async () => {
    const { adapter, received, mediaUrls } = await connected();

    const answer = await deliver(adapter, VOICE_XML);

    expect(answer.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("");
    expect(received[0]?.audio).toMatchObject({ mediaType: "audio/amr", durationSeconds: 0 });
    expect(mediaUrls).toEqual([]);
  });

  it("reads the bytes from qyapi cgi-bin/media/get with the access token and the MediaId", async () => {
    const { adapter, received, mediaUrls } = await connected();
    await deliver(adapter, VOICE_XML);

    expect(await received[0]?.audio?.read()).toEqual(AMR);

    expect(mediaUrls).toEqual([
      "https://qyapi.weixin.qq.com/cgi-bin/media/get?access_token=AT&media_id=media_id",
    ]);
  });

  it("rejects the documented error body with media_error_40007, never naming the token", async () => {
    const { adapter, received } = await connected(
      () =>
        new Response(JSON.stringify({ errcode: 40007, errmsg: "invalid media_id" }), {
          headers: { "content-type": "application/json; charset=utf-8" },
        }),
    );
    await deliver(adapter, VOICE_XML);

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
    await deliver(adapter, VOICE_XML);

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("still acknowledges a video message without dispatching it", async () => {
    const { adapter, received } = await connected();

    const answer = await deliver(adapter, VIDEO_XML);

    expect(answer).toMatchObject({ status: 200, body: "success" });
    expect(received).toEqual([]);
  });
});
