/**
 * A polled audio file (Telegram's `message.audio`: a music or recording file sent as audio, not a
 * voice note) reaches the handler as `event.audio`, deferred like a voice note (OC-103).
 *
 * Updates go through the adapter's own grammy bot (`handleUpdate`). `getFile` is answered by a
 * transformer on the bot's api and `fetch` is stubbed, so nothing reaches api.telegram.org.
 */

import type { Update } from "grammy/types";
import type { MessageEvent } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";
import { AudioReadError } from "../src/read-voice.js";

const TOKEN = "123:fake-token";
const BOT_INFO = {
  id: 1,
  is_bot: true,
  first_name: "bot",
  username: "test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as const;

/** The fields of Bot API `Audio` this adapter reads (https://core.telegram.org/bots/api#audio). */
interface AudioFields {
  file_id?: unknown;
  file_unique_id?: unknown;
  duration?: unknown;
  mime_type?: unknown;
  file_size?: unknown;
  file_name?: unknown;
  title?: unknown;
}

let updateId = 0;

function audioUpdate(audio: AudioFields, extra: Record<string, unknown> = {}): Update {
  updateId += 1;
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 0,
      chat: { id: 100, type: "private", first_name: "u" },
      from: { id: 100, is_bot: false, first_name: "u" },
      audio: { file_unique_id: "u", ...audio },
      ...extra,
    },
  } as unknown as Update;
}

describe("TelegramAdapter reads a polled audio file", () => {
  let adapter: TelegramAdapter;
  let events: MessageEvent[];
  let getFile: Mock<(fileId: string) => Promise<object>>;
  let fetchSpy: Mock<(url: string, init: { signal: AbortSignal }) => Promise<Response>>;
  let stderr: string[];

  beforeEach(() => {
    fetchSpy = vi.fn(async () => new Response(new Uint8Array(500).fill(3), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    stderr = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    adapter = new TelegramAdapter({ token: TOKEN });
    adapter.getBot().botInfo = BOT_INFO as never;
    getFile = vi.fn(async (fileId: string) => ({
      file_id: fileId,
      file_unique_id: "u",
      file_path: `music/${fileId}.mp3`,
    }));
    adapter.getBot().api.config.use(async (_prev, method, payload) => {
      if (method !== "getFile") throw new Error(`unexpected Bot API call: ${method}`);
      const fileId = (payload as { file_id: string }).file_id;
      return { ok: true, result: await getFile(fileId) } as never;
    });
    events = [];
    adapter.onInbound(async (event) => {
      events.push(event);
    });
  });

  afterEach(async () => {
    await adapter.disconnect();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("an audio file reaches the handler as event.audio with its type, duration and size, unread", async () => {
    await adapter.getBot().handleUpdate(
      audioUpdate({
        file_id: "a1",
        duration: 7,
        mime_type: "audio/mpeg",
        file_size: 500,
        file_name: "memo.mp3",
      }),
    );

    expect(events).toHaveLength(1);
    const audio = events[0]?.audio;
    expect(audio?.mediaType).toBe("audio/mpeg");
    expect(audio?.durationSeconds).toBe(7);
    expect(audio?.size).toBe(500);
    expect(getFile).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("read() downloads the audio file once through getFile and the file server", async () => {
    await adapter.getBot().handleUpdate(audioUpdate({ file_id: "a1", duration: 7 }));
    const audio = events[0]?.audio;

    const data = await audio?.read();

    expect(data).toEqual(new Uint8Array(500).fill(3));
    expect(await audio?.read()).toBe(data);
    expect(getFile).toHaveBeenCalledWith("a1");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      `https://api.telegram.org/file/bot${TOKEN}/music/a1.mp3`,
    );
  });

  it("an audio file with no mime type is labelled audio/mpeg, Telegram's usual encoding for audio", async () => {
    await adapter.getBot().handleUpdate(audioUpdate({ file_id: "a1", duration: 1 }));

    expect(events[0]?.audio?.mediaType).toBe("audio/mpeg");
  });

  it("the caption of an audio file is the event text", async () => {
    await adapter
      .getBot()
      .handleUpdate(audioUpdate({ file_id: "a1", duration: 1 }, { caption: "listen to this" }));

    expect(events[0]?.text).toBe("listen to this");
  });

  it("a failed download rejects with AudioReadError whose message never holds the token", async () => {
    fetchSpy.mockResolvedValue(new Response("nope", { status: 404 }));
    await adapter.getBot().handleUpdate(audioUpdate({ file_id: "a1", duration: 1 }));

    const err = await events[0]?.audio?.read().then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(AudioReadError);
    expect((err as AudioReadError).reason).toBe("download_status_404");
    expect((err as Error).message).not.toContain(TOKEN);
    expect(stderr.join("")).toContain("[telegram] audio not read: download_status_404");
    expect(stderr.join("")).not.toContain(TOKEN);
  });

  it("an audio file over the 20 MB getFile limit is refused before any request", async () => {
    await adapter
      .getBot()
      .handleUpdate(audioUpdate({ file_id: "a1", duration: 1, file_size: 21 * 1024 * 1024 }));

    const err = await events[0]?.audio?.read().then(
      () => undefined,
      (e: unknown) => e,
    );

    expect((err as AudioReadError).reason).toBe("too_large");
    expect(getFile).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("an audio object without a file id produces no event.audio and says why on stderr", async () => {
    await adapter.getBot().handleUpdate(audioUpdate({ duration: 1 }));

    expect(events).toHaveLength(1);
    expect("audio" in (events[0] ?? {})).toBe(false);
    expect(stderr.join("")).toContain("[telegram] audio not read: no_file_id");
  });
});
