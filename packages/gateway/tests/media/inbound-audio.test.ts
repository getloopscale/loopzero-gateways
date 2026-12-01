/**
 * `deferInboundAudio`: the shared, lazy and bounded read behind `event.audio` on the adapters that
 * receive audio as an attachment (Mattermost, Discord, Slack).
 *
 * Responses are built with the platform `Response` and `ReadableStream`, the same types the
 * adapters' `fetch` returns, so nothing here reaches a network.
 */

import { describe, expect, it, vi } from "vitest";

import {
  type DeferredAudioOptions,
  deferInboundAudio,
  InboundAudioReadError,
  isAudioMediaType,
} from "../../src/index.js";
import { DEFAULT_AUDIO_MAX_BYTES } from "../../src/media/inbound-audio.js";

const SECRET_URL = "https://files.example.test/download?token=secret-token-value";

function options(overrides: Partial<DeferredAudioOptions> = {}): DeferredAudioOptions {
  return {
    platform: "example",
    mediaType: "audio/ogg",
    request: async () => new Response(Uint8Array.from([1, 2, 3])),
    ...overrides,
  };
}

async function rejection(promise: Promise<unknown>): Promise<InboundAudioReadError> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(InboundAudioReadError);
  return error as InboundAudioReadError;
}

describe("deferInboundAudio", () => {
  it("sends no request until read() is called, then returns the body's bytes", async () => {
    const request = vi.fn(async () => new Response(Uint8Array.from([7, 8, 9])));
    const audio = deferInboundAudio(options({ request }));
    expect(request).not.toHaveBeenCalled();
    expect([...(await audio.read())]).toEqual([7, 8, 9]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reads once: a second read() returns the same bytes without a second request", async () => {
    const request = vi.fn(async () => new Response(Uint8Array.from([4, 5])));
    const audio = deferInboundAudio(options({ request }));
    const first = await audio.read();
    const second = await audio.read();
    expect(second).toBe(first);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("carries the reported media type, size and duration rounded to whole seconds", () => {
    const audio = deferInboundAudio(
      options({ mediaType: "audio/webm", size: 2048, durationSeconds: 3.6 }),
    );
    expect(audio.mediaType).toBe("audio/webm");
    expect(audio.size).toBe(2048);
    expect(audio.durationSeconds).toBe(4);
  });

  it("reports 0 seconds and no size when the platform reported neither, or nonsense", () => {
    const absent = deferInboundAudio(options());
    expect(absent.durationSeconds).toBe(0);
    expect("size" in absent).toBe(false);
    const nonsense = deferInboundAudio(options({ size: Number.NaN, durationSeconds: -2 }));
    expect(nonsense.durationSeconds).toBe(0);
    expect("size" in nonsense).toBe(false);
  });

  it("rejects too_large with no request when the reported size passes the ceiling", async () => {
    const request = vi.fn(async () => new Response(Uint8Array.from([1])));
    const audio = deferInboundAudio(options({ request, size: DEFAULT_AUDIO_MAX_BYTES + 1 }));
    const error = await rejection(audio.read());
    expect(error.reason).toBe("too_large");
    expect(error.platform).toBe("example");
    expect(error.message).toBe("example audio not read: too_large");
    expect(request).not.toHaveBeenCalled();
  });

  it("stops reading a body that sends more than the ceiling, whatever size was reported", async () => {
    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    const audio = deferInboundAudio(
      options({ request: async () => new Response(endless), size: 10, maxBytes: 4096 }),
    );
    expect((await rejection(audio.read())).reason).toBe("too_large");
    expect(pulls).toBeLessThan(10);
  });

  it("rejects timeout when the body stalls after the headers", async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([1]));
      },
    });
    const audio = deferInboundAudio(
      options({ request: async () => new Response(stalled), timeoutMs: 50 }),
    );
    expect((await rejection(audio.read())).reason).toBe("timeout");
  });

  it("rejects timeout when the request itself never answers before the deadline", async () => {
    const audio = deferInboundAudio(
      options({
        request: (signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error(`aborted ${SECRET_URL}`)));
          }),
        timeoutMs: 30,
      }),
    );
    const error = await rejection(audio.read());
    expect(error.reason).toBe("timeout");
    expect(error.message).not.toContain("secret-token-value");
  });

  it("names the status of a response that is not 2xx", async () => {
    const audio = deferInboundAudio(
      options({ request: async () => new Response("denied", { status: 403 }) }),
    );
    const error = await rejection(audio.read());
    expect(error.reason).toBe("download_status_403");
  });

  it("drops the thrown error of a failed request, which may quote a URL holding a token", async () => {
    const audio = deferInboundAudio(
      options({
        request: async () => {
          throw new TypeError(`fetch failed for ${SECRET_URL}`);
        },
      }),
    );
    const error = await rejection(audio.read());
    expect(error.reason).toBe("download_failed");
    expect(error.message).not.toContain("secret-token-value");
    expect(error.message).not.toContain("files.example.test");
    expect(JSON.stringify(error)).not.toContain("secret-token-value");
  });

  it("rejects with the reason the adapter's request returned in place of a response", async () => {
    const audio = deferInboundAudio(
      options({ request: async () => ({ reason: "untrusted_host" }) }),
    );
    expect((await rejection(audio.read())).reason).toBe("untrusted_host");
  });

  it("caches a failure: a second read() rejects the same way without a second request", async () => {
    const request = vi.fn(async () => new Response("gone", { status: 404 }));
    const audio = deferInboundAudio(options({ request }));
    await rejection(audio.read());
    expect((await rejection(audio.read())).reason).toBe("download_status_404");
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe("isAudioMediaType", () => {
  it("accepts audio/* in any case and refuses everything else", () => {
    expect(isAudioMediaType("audio/ogg")).toBe(true);
    expect(isAudioMediaType("Audio/MPEG")).toBe(true);
    expect(isAudioMediaType("audio/webm; codecs=opus")).toBe(true);
    expect(isAudioMediaType("video/mp4")).toBe(false);
    expect(isAudioMediaType("application/ogg")).toBe(false);
    expect(isAudioMediaType("")).toBe(false);
    expect(isAudioMediaType(undefined)).toBe(false);
    expect(isAudioMediaType(42)).toBe(false);
  });
});
