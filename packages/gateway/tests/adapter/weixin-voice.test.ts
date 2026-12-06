/**
 * A WeChat or WeCom voice message as `event.audio` (row H-2).
 *
 * The fields follow the documented voice message XML (WeChat "Receiving standard messages",
 * https://developers.weixin.qq.com/doc/service/en/guide/product/message/Receiving_standard_messages.html;
 * WeCom https://developer.work.weixin.qq.com/document/path/90239; both read 2026-12-03). The media
 * call and its error body follow "Get Temporary Media"
 * (https://developers.weixin.qq.com/doc/service/api/material/temporary/api_getmedia.html) and
 * WeCom's "获取临时素材" (https://developer.work.weixin.qq.com/document/path/90254), answered
 * in-process here.
 */

import { describe, expect, it } from "vitest";

import { deferWeixinVoice, type WeixinVoiceSource } from "../../src/adapter/weixin-voice.js";
import { InboundAudioReadError } from "../../src/media/inbound-audio.js";

const TOKEN = "weixin-access-token";
const AMR = new TextEncoder().encode("#!AMR\n\u0001\u0002");

/** The documented voice example, `Format` set to the documented `amr`. */
const VOICE_FIELDS = {
  ToUserName: "toUser",
  FromUserName: "fromUser",
  CreateTime: "1357290913",
  MsgType: "voice",
  MediaId: "media_id",
  Format: "amr",
  MsgId: "1234567890123456",
} as const;

function mediaServer(
  answer: () => Response = () =>
    new Response(AMR as Uint8Array<ArrayBuffer>, { headers: { "content-type": "audio/amr" } }),
  accessToken: () => Promise<string> = async () => TOKEN,
) {
  const urls: string[] = [];
  const source: WeixinVoiceSource = {
    platform: "wechat",
    apiBase: "https://api.weixin.qq.com",
    accessToken,
    fetch: async (url) => {
      urls.push(url);
      return answer();
    },
  };
  return { urls, source };
}

async function readError(source: WeixinVoiceSource): Promise<InboundAudioReadError> {
  const error = await deferWeixinVoice(VOICE_FIELDS, source)
    ?.read()
    .catch((err: unknown) => err);
  expect(error).toBeInstanceOf(InboundAudioReadError);
  return error as InboundAudioReadError;
}

describe("a Weixin voice message", () => {
  it("is described without a request, AMR by its Format and with no duration", () => {
    const { source, urls } = mediaServer();

    const audio = deferWeixinVoice(VOICE_FIELDS, source);

    expect(audio).toMatchObject({ mediaType: "audio/amr", durationSeconds: 0 });
    expect(urls).toEqual([]);
  });

  it("is read once from cgi-bin/media/get with the access token and the media id", async () => {
    const { source, urls } = mediaServer();
    const audio = deferWeixinVoice(VOICE_FIELDS, source);

    expect(await audio?.read()).toEqual(AMR);
    expect(await audio?.read()).toEqual(AMR);

    expect(urls).toEqual([
      `https://api.weixin.qq.com/cgi-bin/media/get?access_token=${TOKEN}&media_id=media_id`,
    ]);
  });

  it("names speex as audio/speex", () => {
    const { source } = mediaServer();

    expect(deferWeixinVoice({ ...VOICE_FIELDS, Format: "speex" }, source)?.mediaType).toBe(
      "audio/speex",
    );
  });

  it("rejects the documented error body answered with 200 as media_error_<errcode>, never as audio", async () => {
    const { source } = mediaServer(
      () =>
        new Response(JSON.stringify({ errcode: 40007, errmsg: "invalid media_id" }), {
          headers: { "content-type": "application/json; encoding=utf-8" },
        }),
    );

    const error = await readError(source);

    expect(error.reason).toBe("media_error_40007");
    expect(error.message).not.toContain(TOKEN);
  });

  it("rejects a text answer with no errcode as media_error_unreadable", async () => {
    const { source } = mediaServer(
      () => new Response("busy", { headers: { "content-type": "text/plain" } }),
    );

    expect((await readError(source)).reason).toBe("media_error_unreadable");
  });

  it("rejects a failed status with download_status_<code>, never naming the token", async () => {
    const { source } = mediaServer(() => new Response(null, { status: 502 }));

    const error = await readError(source);

    expect(error.reason).toBe("download_status_502");
    expect(error.message).not.toContain(TOKEN);
  });

  it("rejects with token_unavailable and sends nothing when no access token can be had", async () => {
    const { source, urls } = mediaServer(undefined, async () => {
      throw new Error(`token answered error 40013: invalid appid ${TOKEN}`);
    });

    const error = await readError(source);

    expect(error.reason).toBe("token_unavailable");
    expect(error.message).not.toContain(TOKEN);
    expect(urls).toEqual([]);
  });

  it("rejects audio whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { source } = mediaServer(
      () =>
        new Response(big as Uint8Array<ArrayBuffer>, { headers: { "content-type": "audio/amr" } }),
    );

    expect((await readError(source)).reason).toBe("too_large");
  });

  it("is undefined for a text message and for a voice message with no MediaId", () => {
    const { source } = mediaServer();

    expect(deferWeixinVoice({ ...VOICE_FIELDS, MsgType: "text" }, source)).toBeUndefined();
    expect(deferWeixinVoice({ ...VOICE_FIELDS, MediaId: "" }, source)).toBeUndefined();
  });
});
