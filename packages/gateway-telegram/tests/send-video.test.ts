/**
 * TelegramAdapter.sendMessage with a video attachment: it goes out through `sendVideo` with
 * `supports_streaming`, so the chat plays the clip in place instead of offering a file. The Bot API
 * documents MPEG4 as the format its clients play ("Telegram clients support MPEG4 videos (other
 * formats may be sent as Document)") and 50 MB as a bot's upload limit.
 *
 * Every platform call is a spy on the bot's own `api` object, so nothing reaches api.telegram.org.
 */

import { InputFile } from "grammy";
import type { OutboundAttachment, OutboundMessage } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";

const CHANNEL = { id: "100", type: "dm" } as const;
/** The bound this adapter puts on an outbound video: 50 MiB. */
const MAX_VIDEO_BYTES = 52428800;

type Send = Mock<(...args: unknown[]) => Promise<{ message_id: number }>>;

function video(
  bytes: Uint8Array = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
  mediaType = "video/mp4",
) {
  return {
    kind: "video",
    mediaType,
    data: bytes,
    filename: "clip.mp4",
  } as const satisfies OutboundAttachment;
}

function out(text: string, attachments: ReadonlyArray<OutboundAttachment>): OutboundMessage {
  return { channel: CHANNEL, text, attachments };
}

describe("TelegramAdapter.sendMessage with a video attachment", () => {
  let adapter: TelegramAdapter;
  let sendVideo: Send;
  let sendDocument: Send;
  let nextId: number;

  beforeEach(() => {
    adapter = new TelegramAdapter({ token: "fake:token" });
    nextId = 42;
    sendVideo = vi.fn(async () => ({ message_id: nextId++ }));
    sendDocument = vi.fn(async () => ({ message_id: nextId++ }));
    const api = adapter.getBot().api;
    vi.spyOn(api, "sendVideo").mockImplementation(sendVideo as never);
    vi.spyOn(api, "sendDocument").mockImplementation(sendDocument as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
    vi.restoreAllMocks();
  });

  it("declares the video kind", () => {
    expect(adapter.capabilities.attachments).toContain("video");
  });

  it("sends an MP4 through sendVideo, playable while it loads, with the text as its caption", async () => {
    const clip = video();

    const result = await adapter.sendMessage(out("here is the clip", [clip]));

    expect(result).toEqual({ ok: true, messageId: "42" });
    expect(sendDocument).not.toHaveBeenCalled();
    const [chatId, file, options] = sendVideo.mock.calls[0] as [
      number,
      InputFile,
      Record<string, unknown>,
    ];
    expect(chatId).toBe(100);
    expect(file).toBeInstanceOf(InputFile);
    expect(await file.toRaw()).toEqual(clip.data);
    expect(options).toMatchObject({ caption: "here is the clip", supports_streaming: true });
  });

  it("refuses a video that is not MP4 before any call", async () => {
    const result = await adapter.sendMessage(out("clip", [video(undefined, "video/webm")]));

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("invalid_attachment");
    expect(sendVideo).not.toHaveBeenCalled();
  });

  it("refuses a video over 50 MiB before any call", async () => {
    const result = await adapter.sendMessage(
      out("clip", [video(new Uint8Array(MAX_VIDEO_BYTES + 1))]),
    );

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("invalid_attachment");
    expect(sendVideo).not.toHaveBeenCalled();
  });
});
