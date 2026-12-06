/**
 * An inbound LINE audio message as `event.audio` (row H-2).
 *
 * The webhook event follows the Messaging API reference, "Audio" message event object
 * (https://developers.line.biz/en/reference/messaging-api/#message-event, read 2026-12-02): an
 * `audio` message with `id`, `duration` in milliseconds and `contentProvider`. The bytes of
 * LINE-hosted audio come from "Get content"
 * (https://developers.line.biz/en/reference/messaging-api/#get-content), answered in-process here.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { LineAdapter } from "../src/adapter.js";
import { lineEventToMessageEvent } from "../src/normalize.js";
import type { LineAudioSource } from "../src/read-audio.js";
import type { LineWebhookEvent } from "../src/types.js";

const TOKEN = "line-channel-access-token";
const M4A = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);

/** The documented example: a 60 s audio message a LINE user sent. */
function audioEvent(
  overrides: Partial<NonNullable<LineWebhookEvent["message"]>> = {},
): LineWebhookEvent {
  return {
    type: "message",
    timestamp: 1_700_000_000_000,
    replyToken: "reply-token-1",
    source: { type: "user", userId: "U4af4980629" },
    message: {
      id: "325708",
      type: "audio",
      duration: 60_000,
      contentProvider: { type: "line" },
      ...overrides,
    },
  };
}

function contentServer(
  answer: () => Response = () => new Response(M4A as Uint8Array<ArrayBuffer>),
) {
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    requests.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
    return answer();
  };
  const source: LineAudioSource = { channelAccessToken: TOKEN, fetch };
  return { requests, source, fetch };
}

describe("an inbound LINE audio message", () => {
  it("carries the audio as event.audio with empty text and the duration in seconds", () => {
    const { source, requests } = contentServer();

    const event = lineEventToMessageEvent(audioEvent(), source);

    expect(event?.text).toBe("");
    expect(event?.audio).toMatchObject({ mediaType: "audio/mp4", durationSeconds: 60 });
    expect(requests).toEqual([]);
  });

  it("reads LINE-hosted audio once from the Get content endpoint with the channel access token", async () => {
    const { source, requests } = contentServer();
    const event = lineEventToMessageEvent(audioEvent(), source);

    expect(await event?.audio?.read()).toEqual(M4A);
    expect(await event?.audio?.read()).toEqual(M4A);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api-data.line.me/v2/bot/message/325708/content");
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("reads external audio from originalContentUrl with no credential", async () => {
    const { source, requests } = contentServer();
    const event = lineEventToMessageEvent(
      audioEvent({
        contentProvider: { type: "external", originalContentUrl: "https://cdn.example.com/a.m4a" },
      }),
      source,
    );

    await event?.audio?.read();

    expect(requests[0]?.url).toBe("https://cdn.example.com/a.m4a");
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });

  it("refuses an external audio URL that is not https without sending a request", async () => {
    const { source, requests } = contentServer();
    const event = lineEventToMessageEvent(
      audioEvent({
        contentProvider: { type: "external", originalContentUrl: "http://cdn.example.com/a.m4a" },
      }),
      source,
    );

    const error = await event?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("insecure_url");
    expect(requests).toEqual([]);
  });

  it("rejects with InboundAudioReadError naming the status, never the token, when LINE refuses", async () => {
    const { source } = contentServer(() => new Response("{}", { status: 404 }));
    const event = lineEventToMessageEvent(audioEvent(), source);

    const error = await event?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("download_status_404");
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("rejects audio whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { source } = contentServer(() => new Response(big as Uint8Array<ArrayBuffer>));
    const event = lineEventToMessageEvent(audioEvent(), source);

    const error = await event?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("reports 0 seconds when LINE leaves the duration out", () => {
    const { source } = contentServer();
    const event = lineEventToMessageEvent(audioEvent({ duration: undefined }), source);

    expect(event?.audio?.durationSeconds).toBe(0);
  });

  it("still drops an audio message when no audio source is given", () => {
    expect(lineEventToMessageEvent(audioEvent())).toBeUndefined();
  });

  it("reaches the handler with event.audio through dispatchWebhookBody", async () => {
    const server = contentServer();
    const adapter = new LineAdapter({
      channelSecret: "secret",
      channelAccessToken: TOKEN,
      __fetch: server.fetch,
    });
    const received: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      received.push(event);
    });

    const outcome = await adapter.dispatchWebhookBody({ events: [audioEvent()] });

    expect(outcome).toBe("ok");
    expect(received).toHaveLength(1);
    expect(await received[0]?.audio?.read()).toEqual(M4A);
    expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });
});
