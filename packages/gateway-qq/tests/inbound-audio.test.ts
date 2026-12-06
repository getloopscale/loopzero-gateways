/**
 * An inbound QQ voice message as `event.audio` (row H-2).
 *
 * The webhook body follows "单聊消息事件" (`C2C_MESSAGE_CREATE`,
 * https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html, read
 * 2026-12-03): its example 1 (`id`, `author`, `message_type`, `message_scene`, `timestamp`), with
 * one entry in `attachments` built from the documented MessageAttachment fields (`url`,
 * `filename`, `size`, `content_type` `voice`, `voice_wav_url`, `asr_refer_text`), since the page
 * gives no voice example. The attachment hosts are answered in-process.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { QQAdapter, type QQMediaFetch, signQQ } from "../src/index.js";

const SECRET = "secret";
const WAV = new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WAVE");
const SILK_URL = "https://multimedia.example.qq.com/download?fileid=voice1";
const WAV_URL = "https://multimedia.example.qq.com/download?fileid=voice1&spec=wav";

interface Attachment {
  url?: string;
  filename?: string;
  size?: number;
  content_type?: string;
  voice_wav_url?: string;
  asr_refer_text?: string;
}

const VOICE: Attachment = {
  url: SILK_URL,
  filename: "voice1.amr",
  size: 4096,
  content_type: "voice",
  voice_wav_url: WAV_URL,
  asr_refer_text: "hello",
};

/** Example 1 of the event reference, with `attachments` and no `content`. */
function voiceBody(attachments: Attachment[] = [VOICE], content?: string): string {
  return JSON.stringify({
    op: 0,
    t: "C2C_MESSAGE_CREATE",
    d: {
      id: "ROBOT1.0_voice",
      author: {
        id: "A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4",
        user_openid: "A1B2C3D4E5F6A1B2C3D4E5F6A1B2C3D4",
        union_openid: "",
        username: "",
        bot: false,
      },
      ...(content === undefined ? {} : { content }),
      message_type: 0,
      message_scene: { source: "default", ext: ["msg_idx=REFIDX_xxxxxxxxxxxxxxx=="] },
      attachments,
      timestamp: "2026-07-21T10:00:00+08:00",
    },
  });
}

function signed(raw: string) {
  const ts = String(Math.floor(Date.now() / 1000));
  return [raw, signQQ(SECRET, ts + raw), ts] as const;
}

function subscribed(media: () => Response = () => new Response(WAV as Uint8Array<ArrayBuffer>)) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const mediaFetch: QQMediaFetch = async (url, init) => {
    requests.push({ url, init });
    return media();
  };
  const adapter = new QQAdapter({
    appId: "a",
    appSecret: SECRET,
    fetch: async () => ({ status: 200, text: async () => "{}" }),
    mediaFetch,
  });
  const received: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    received.push(event);
  });
  return { adapter, received, requests };
}

describe("an inbound QQ voice message", () => {
  it("reaches the handler with empty text and event.audio as WAV, nothing downloaded yet", async () => {
    const { adapter, received, requests } = subscribed();

    const answer = await adapter.handleWebhook(...signed(voiceBody()));

    expect(answer.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("");
    expect(received[0]?.audio).toMatchObject({ mediaType: "audio/wav", durationSeconds: 0 });
    expect(requests).toEqual([]);
  });

  it("reads voice_wav_url once, with no credential", async () => {
    const { adapter, received, requests } = subscribed();
    await adapter.handleWebhook(...signed(voiceBody()));

    expect(await received[0]?.audio?.read()).toEqual(WAV);
    expect(await received[0]?.audio?.read()).toEqual(WAV);

    expect(requests.map((r) => r.url)).toEqual([WAV_URL]);
    expect(requests[0]?.init.headers).toBeUndefined();
  });

  it("reads the SILK url, with its reported size, when QQ sends no WAV", async () => {
    const { adapter, received, requests } = subscribed();
    await adapter.handleWebhook(...signed(voiceBody([{ ...VOICE, voice_wav_url: undefined }])));

    await received[0]?.audio?.read();

    expect(received[0]?.audio).toMatchObject({ mediaType: "audio/silk", size: 4096 });
    expect(requests.map((r) => r.url)).toEqual([SILK_URL]);
  });

  it("refuses a voice URL that is not https without sending a request", async () => {
    const { adapter, received, requests } = subscribed();
    await adapter.handleWebhook(
      ...signed(voiceBody([{ ...VOICE, voice_wav_url: "http://multimedia.example.qq.com/v" }])),
    );

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("insecure_url");
    expect(requests).toEqual([]);
  });

  it("rejects with download_status_<code>, never naming the URL, when the host refuses", async () => {
    const { adapter, received } = subscribed(() => new Response(null, { status: 403 }));
    await adapter.handleWebhook(...signed(voiceBody()));

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("download_status_403");
    expect((error as Error).message).not.toContain("multimedia");
  });

  it("rejects a voice file whose reported size passes 20 MiB with too_large and no request", async () => {
    const { adapter, received, requests } = subscribed();
    const oversize = { ...VOICE, voice_wav_url: undefined, size: 20 * 1024 * 1024 + 1 };
    await adapter.handleWebhook(...signed(voiceBody([oversize])));

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
    expect(requests).toEqual([]);
  });

  it("delivers a text message with an image attachment unchanged, with no audio", async () => {
    const { adapter, received } = subscribed();
    const image = { url: "https://multimedia.example.qq.com/i", content_type: "image/png" };

    await adapter.handleWebhook(...signed(voiceBody([image], " hi")));

    expect(received[0]?.text).toBe("hi");
    expect(received[0]?.audio).toBeUndefined();
  });

  it("still drops a message with neither text nor a voice attachment", async () => {
    const { adapter, received } = subscribed();
    const image = { url: "https://multimedia.example.qq.com/i", content_type: "image/png" };

    const answer = await adapter.handleWebhook(...signed(voiceBody([image])));

    expect(answer.reason).toBe("not a direct text message");
    expect(received).toEqual([]);
  });
});
