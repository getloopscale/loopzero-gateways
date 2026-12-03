/**
 * An inbound Zalo voice message as `event.audio` (row H-2).
 *
 * The listener message follows zca-js 2.4.0 (https://github.com/RFS-ADRENO/zca-js, read
 * 2026-12-03): a `UserMessage` has `type`, `threadId`, `isSelf` and `data`, a `TMessage` whose
 * `msgType` is `"chat.voice"` for a voice message (`getClientMessageType` in `dist/utils.js`) and
 * whose `content` is a `TAttachmentContent` (`title`, `description`, `href`, `thumb`,
 * `childnumber`, `action`, `params`, `type`) with the recording's URL in `href`
 * (`dist/models/Message.d.ts`). zca-js documents no example payload; the values below are
 * placeholders in that declared shape. The recording's host is answered in-process.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { ZaloPersonalAdapter } from "../src/index.js";
import { CREDENTIALS, FakeZaloApi, text } from "./fakes.js";

const M4A = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);
const VOICE_URL = "https://voice.example.zdn.vn/voice/abc.m4a";

/** zca-js `TAttachmentContent` of a voice message. */
function voiceContent(href: string = VOICE_URL) {
  return {
    title: "",
    description: "",
    href,
    thumb: "",
    childnumber: 0,
    action: "",
    params: "",
    type: "",
  };
}

function voiceMessage(href?: string, msgId = "v1") {
  const message = text(voiceContent(href), { msgId });
  return { ...message, data: { ...message.data, msgType: "chat.voice" } };
}

function recordingHost(
  answer: () => Response = () => new Response(M4A as Uint8Array<ArrayBuffer>),
) {
  const requests: Array<{ url: string; headers: unknown }> = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    requests.push({ url, headers: init.headers });
    return answer();
  };
  return { requests, fetch };
}

async function connected(fetch: (url: string, init: RequestInit) => Promise<Response>) {
  const api = new FakeZaloApi();
  const adapter = new ZaloPersonalAdapter({
    credentials: CREDENTIALS,
    login: async () => api,
    __fetch: fetch,
  });
  const events: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    events.push(event);
  });
  await adapter.connect();
  return { api, events };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("an inbound Zalo voice message", () => {
  it("carries event.audio as M4A with empty text, and downloads nothing yet", async () => {
    const host = recordingHost();
    const { api, events } = await connected(host.fetch);

    api.emit(voiceMessage());
    await settle();

    expect(events).toHaveLength(1);
    expect(events[0]?.text).toBe("");
    expect(events[0]?.audio).toMatchObject({ mediaType: "audio/mp4", durationSeconds: 0 });
    expect(host.requests).toEqual([]);
  });

  it("reads the recording once from href with no credential", async () => {
    const host = recordingHost();
    const { api, events } = await connected(host.fetch);
    api.emit(voiceMessage());
    await settle();

    expect(await events[0]?.audio?.read()).toEqual(M4A);
    expect(await events[0]?.audio?.read()).toEqual(M4A);

    expect(host.requests).toEqual([{ url: VOICE_URL, headers: undefined }]);
  });

  it("rejects with InboundAudioReadError naming the status when the host refuses", async () => {
    const host = recordingHost(() => new Response("gone", { status: 404 }));
    const { api, events } = await connected(host.fetch);
    api.emit(voiceMessage());
    await settle();

    const error = await events[0]?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("download_status_404");
    expect((error as Error).message).not.toContain(VOICE_URL);
  });

  it("rejects a recording whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const host = recordingHost(() => new Response(big as Uint8Array<ArrayBuffer>));
    const { api, events } = await connected(host.fetch);
    api.emit(voiceMessage());
    await settle();

    const error = await events[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("refuses an href that is not https without sending a request", async () => {
    const host = recordingHost();
    const { api, events } = await connected(host.fetch);
    api.emit(voiceMessage("http://voice.example.zdn.vn/voice/abc.m4a"));
    await settle();

    const error = await events[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("insecure_url");
    expect(host.requests).toEqual([]);
  });

  it("leaves a text message without audio", async () => {
    const host = recordingHost();
    const { api, events } = await connected(host.fetch);

    api.emit(text("hello", { msgId: "t1" }));
    await settle();

    expect(events[0]?.text).toBe("hello");
    expect(events[0]?.audio).toBeUndefined();
  });

  it("still skips an attachment that is not a voice message", async () => {
    const host = recordingHost();
    const { api, events } = await connected(host.fetch);
    const photo = text(voiceContent("https://photo.example.zdn.vn/p.jpg"), { msgId: "p1" });

    api.emit({ ...photo, data: { ...photo.data, msgType: "chat.photo" } });
    await settle();

    expect(events).toEqual([]);
  });
});
