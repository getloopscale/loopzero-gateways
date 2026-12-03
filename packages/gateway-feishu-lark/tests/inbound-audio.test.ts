/**
 * An inbound Feishu/Lark audio message as `event.audio` (row H-2).
 *
 * The event follows `im.message.receive_v1` with `message_type: "audio"`, whose `content` is the
 * documented example of an audio message's content (Message content description, "audio",
 * https://open.larksuite.com/document/server-docs/im-v1/message-content-description/message_content,
 * read 2026-12-03): `{"file_key": "75235e0c-4f92-430a-a99b-8446610223cg", "duration": 2000}`, the
 * duration in milliseconds. The bytes come from "Obtain resource files in messages"
 * (https://open.larksuite.com/document/server-docs/im-v1/message/get, read 2026-12-03),
 * `GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type=file` with a tenant access
 * token; the open platform is answered in-process here.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { FeishuLarkAdapter } from "../src/adapter.js";
import { normalizeLarkMessage } from "../src/normalize.js";
import type { LarkResourceDownload } from "../src/read-audio.js";
import { createLarkTransport, type LarkSdk } from "../src/transport.js";
import type { LarkConnectionHandlers, LarkTransport } from "../src/types.js";
import { larkEvent } from "./fixtures.js";

const APP_ID = "cli_0123456789abcdef";
const TOKEN = "t-tenant-access-token";
const FILE_KEY = "75235e0c-4f92-430a-a99b-8446610223cg";
/** Documented example content of an audio message. */
const AUDIO_CONTENT = JSON.stringify({ file_key: FILE_KEY, duration: 2000 });
const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2]);

function audioEvent(): Record<string, unknown> {
  return larkEvent({ messageType: "audio", content: AUDIO_CONTENT });
}

function recordingDownload(
  answer: () => Response = () => new Response(OGG as Uint8Array<ArrayBuffer>),
) {
  const calls: Array<{ messageId: string; fileKey: string }> = [];
  const download: LarkResourceDownload = async (messageId, fileKey) => {
    calls.push({ messageId, fileKey });
    return answer();
  };
  return { calls, download };
}

function audioOf(result: ReturnType<typeof normalizeLarkMessage>) {
  if (result.kind !== "event") throw new Error(`expected an event, got ${result.kind}`);
  return result.event;
}

describe("an inbound Feishu/Lark audio message", () => {
  it("carries the audio as event.audio with empty text and the duration in seconds", () => {
    const { download, calls } = recordingDownload();

    const event = audioOf(normalizeLarkMessage(audioEvent(), 0, download));

    expect(event.text).toBe("");
    expect(event.audio).toMatchObject({ mediaType: "audio/ogg", durationSeconds: 2 });
    expect(calls).toEqual([]);
  });

  it("reads the resource once, by message id and file key", async () => {
    const { download, calls } = recordingDownload();
    const event = audioOf(normalizeLarkMessage(audioEvent(), 0, download));

    expect(await event.audio?.read()).toEqual(OGG);
    expect(await event.audio?.read()).toEqual(OGG);

    expect(calls).toEqual([{ messageId: "om_1", fileKey: FILE_KEY }]);
  });

  it("rejects with InboundAudioReadError naming the status when Lark refuses", async () => {
    const { download } = recordingDownload(
      () =>
        new Response(JSON.stringify({ code: 234003, msg: "File not in message." }), {
          status: 400,
        }),
    );
    const event = audioOf(normalizeLarkMessage(audioEvent(), 0, download));

    const error = await event.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("download_status_400");
  });

  it("rejects audio whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { download } = recordingDownload(() => new Response(big as Uint8Array<ArrayBuffer>));
    const event = audioOf(normalizeLarkMessage(audioEvent(), 0, download));

    const error = await event.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("skips an audio message when no download is given, and an audio content with no file key", () => {
    const { download } = recordingDownload();

    expect(normalizeLarkMessage(audioEvent(), 0).kind).toBe("skip");
    expect(
      normalizeLarkMessage(larkEvent({ messageType: "audio", content: "{}" }), 0, download).kind,
    ).toBe("skip");
  });

  it("leaves a text message unchanged, with no audio", () => {
    const { download } = recordingDownload();

    const event = audioOf(normalizeLarkMessage(larkEvent(), 0, download));

    expect(event.text).toBe("hello");
    expect(event.audio).toBeUndefined();
  });
});

describe("the default transport's resource download", () => {
  function fakeSdk(tokenAnswer: Record<string, unknown>): { sdk: LarkSdk; tokenCalls: number[] } {
    const tokenCalls: number[] = [];
    class Client {
      readonly auth = {
        tenantAccessToken: {
          internal: async () => {
            tokenCalls.push(1);
            return tokenAnswer;
          },
        },
      };
      readonly im = { message: { create: async () => ({}), reply: async () => ({}) } };
    }
    const sdk = {
      Domain: { Feishu: 0, Lark: 1 },
      Client,
      WSClient: class {},
      EventDispatcher: class {},
    } as unknown as LarkSdk;
    return { sdk, tokenCalls };
  }

  function recordingFetch() {
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      requests.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
      return new Response(OGG as Uint8Array<ArrayBuffer>);
    }) as typeof fetch;
    return { requests, fetchImpl };
  }

  it("asks the app's own Lark host with the tenant token, fetching the token once", async () => {
    const { sdk, tokenCalls } = fakeSdk({ code: 0, tenant_access_token: TOKEN, expire: 7200 });
    const { requests, fetchImpl } = recordingFetch();
    const transport = createLarkTransport(
      { appId: APP_ID, appSecret: "s", domain: "lark" },
      async () => sdk,
      fetchImpl,
    );
    const signal = new AbortController().signal;

    await transport.downloadResource?.("om_1", FILE_KEY, signal);
    await transport.downloadResource?.("om_2", FILE_KEY, signal);

    expect(requests[0]?.url).toBe(
      `https://open.larksuite.com/open-apis/im/v1/messages/om_1/resources/${FILE_KEY}?type=file`,
    );
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(tokenCalls).toHaveLength(1);
  });

  it("sends nothing and names the code when Lark refuses the tenant token", async () => {
    const { sdk } = fakeSdk({ code: 10003, msg: "invalid app_secret" });
    const { requests, fetchImpl } = recordingFetch();
    const transport = createLarkTransport(
      { appId: APP_ID, appSecret: "s" },
      async () => sdk,
      fetchImpl,
    );

    const answer = await transport.downloadResource?.(
      "om_1",
      FILE_KEY,
      new AbortController().signal,
    );

    expect(answer).toEqual({ reason: "tenant_token_refused_10003" });
    expect(requests).toEqual([]);
  });
});

describe("FeishuLarkAdapter with an audio message", () => {
  it("delivers event.audio read through the transport's resource download", async () => {
    let handlers: LarkConnectionHandlers | undefined;
    const downloads: string[] = [];
    const transport: LarkTransport = {
      tenantToken: async () => ({ code: 0 }),
      start: async (h) => {
        handlers = h;
      },
      createMessage: async () => ({ code: 0 }),
      replyMessage: async () => ({ code: 0 }),
      downloadResource: async (messageId, fileKey) => {
        downloads.push(`${messageId}/${fileKey}`);
        return new Response(OGG as Uint8Array<ArrayBuffer>);
      },
      close: () => undefined,
    };
    const adapter = new FeishuLarkAdapter({ appId: APP_ID, appSecret: "secret", transport });
    const received: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      received.push(event);
    });
    await adapter.connect();

    handlers?.onMessage(audioEvent());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toHaveLength(1);
    expect(await received[0]?.audio?.read()).toEqual(OGG);
    expect(downloads).toEqual([`om_1/${FILE_KEY}`]);
  });
});
