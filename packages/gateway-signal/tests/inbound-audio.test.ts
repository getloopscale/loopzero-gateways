/**
 * A Signal voice note or audio attachment as `event.audio` (row H-2).
 *
 * The envelope's attachment follows signal-cli's `JsonAttachment` (contentType, filename, id,
 * size, width, height, caption, uploadTimestamp, isVoiceNote; `src/main/java/org/asamk/signal/json/
 * JsonAttachment.java`, read 2026-12-02). The bytes come from the `getAttachment` command, which
 * answers `JsonAttachmentData`, `{ "data": "<base64>" }` (signal-cli manual, "getAttachment",
 * https://github.com/AsamK/signal-cli/blob/master/man/signal-cli.1.adoc). The child is scripted.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { SignalAdapter } from "../src/index.js";
import type { SignalAttachment } from "../src/read-audio.js";
import { type FakeChild, fakeSpawn, until } from "./fake-child.js";

const ACCOUNT = "+5511999990000";
const AAC = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 1, 2, 3, 4]);

/** signal-cli's `JsonAttachment` for a voice note, every field it prints. */
const VOICE_NOTE: Required<SignalAttachment> & {
  width: number | null;
  height: number | null;
  caption: string | null;
  uploadTimestamp: number | null;
} = {
  contentType: "audio/aac",
  filename: null,
  id: "pnR0Hkt0Se2aD3zH1x0w.aac",
  size: AAC.length,
  width: null,
  height: null,
  caption: null,
  uploadTimestamp: 1_700_000_000_000,
  isVoiceNote: true,
};

async function connected(): Promise<{ adapter: SignalAdapter; child: FakeChild }> {
  const fake = fakeSpawn();
  const adapter = new SignalAdapter({ account: ACCOUNT, spawn: fake.spawn });
  const connecting = adapter.connect();
  await until(() => fake.children[0]?.last("listGroups") !== undefined, "listGroups");
  const child = fake.children[0] as FakeChild;
  child.answer((child.last("listGroups") as { id: number }).id, []);
  expect(await connecting).toBe(true);
  return { adapter, child };
}

async function voiceNoteEvent(
  attachments: readonly Record<string, unknown>[] = [VOICE_NOTE],
  group?: string,
): Promise<{ adapter: SignalAdapter; child: FakeChild; event: MessageEvent }> {
  const { adapter, child } = await connected();
  const events: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    events.push(event);
  });
  child.receive({
    sourceNumber: "+5511988887777",
    sourceUuid: "uuid-ana",
    timestamp: 42,
    dataMessage: {
      timestamp: 42,
      message: null,
      attachments,
      ...(group === undefined ? {} : { groupInfo: { groupId: group } }),
    },
  });
  await until(() => events.length === 1, "one event");
  return { adapter, child, event: events[0] as MessageEvent };
}

/** Answer the pending `getAttachment` request with `answer`. */
async function answerGetAttachment(
  child: FakeChild,
  answer: (id: number) => void,
): Promise<Record<string, unknown>> {
  await until(() => child.last("getAttachment") !== undefined, "getAttachment");
  const request = child.last("getAttachment") as { id: number; params: Record<string, unknown> };
  answer(request.id);
  return request.params;
}

describe("an inbound Signal voice note", () => {
  it("reaches the handler with empty text and event.audio, before any request", async () => {
    const { child, event } = await voiceNoteEvent();

    expect(event.text).toBe("");
    expect(event.audio).toMatchObject({ mediaType: "audio/aac", size: AAC.length });
    expect(child.last("getAttachment")).toBeUndefined();
  });

  it("reads the bytes once with getAttachment, naming the id and the sender", async () => {
    const { child, event } = await voiceNoteEvent();

    const reading = event.audio?.read();
    const params = await answerGetAttachment(child, (id) =>
      child.answer(id, { data: Buffer.from(AAC).toString("base64") }),
    );

    expect(await reading).toEqual(AAC);
    expect(await event.audio?.read()).toEqual(AAC);
    expect(params).toEqual({ id: VOICE_NOTE.id, recipient: "+5511988887777" });
    expect(child.written.filter((w) => w.method === "getAttachment")).toHaveLength(1);
  });

  it("names the group in getAttachment for a group message", async () => {
    const { child, event } = await voiceNoteEvent([VOICE_NOTE], "Z3JvdXA=");

    const reading = event.audio?.read();
    const params = await answerGetAttachment(child, (id) =>
      child.answer(id, { data: Buffer.from(AAC).toString("base64") }),
    );

    await reading;
    expect(params).toEqual({ id: VOICE_NOTE.id, groupId: "Z3JvdXA=" });
  });

  it("carries the first audio/* attachment that is not a voice note, and skips an image", async () => {
    const image = { ...VOICE_NOTE, id: "img.jpg", contentType: "image/jpeg", isVoiceNote: false };
    const song = { ...VOICE_NOTE, id: "song.mp3", contentType: "audio/mpeg", isVoiceNote: false };

    const { event } = await voiceNoteEvent([image, song]);

    expect(event.audio?.mediaType).toBe("audio/mpeg");
  });

  it("produces no event for an envelope whose only attachment is an image", async () => {
    const { adapter, child } = await connected();
    const events: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      events.push(event);
    });
    child.receive({
      sourceUuid: "uuid-ana",
      timestamp: 7,
      dataMessage: {
        timestamp: 7,
        attachments: [{ ...VOICE_NOTE, contentType: "image/png", isVoiceNote: false }],
      },
    });
    child.receive({
      sourceUuid: "uuid-ana",
      timestamp: 8,
      dataMessage: { timestamp: 8, message: "marker" },
    });
    await until(() => events.length === 1, "the marker event");

    expect(events[0]?.text).toBe("marker");
  });

  it("rejects too_large for an attachment reported over 20 MiB, without a request", async () => {
    const { child, event } = await voiceNoteEvent([{ ...VOICE_NOTE, size: 20 * 1024 * 1024 + 1 }]);

    const error = await event.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
    expect(child.last("getAttachment")).toBeUndefined();
  });

  it("rejects with the signal-cli error code, never its message, when getAttachment fails", async () => {
    const { child, event } = await voiceNoteEvent();

    const reading = event.audio?.read().catch((err: unknown) => err);
    await answerGetAttachment(child, (id) =>
      child.fail(
        id,
        -1,
        "Attachment file not found: /home/someone/.local/share/signal-cli/attachments/x",
      ),
    );
    const error = await reading;

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("signal_cli_error_-1");
    expect((error as Error).message).not.toContain("/home/");
  });

  it("rejects no_data when the answer carries no base64 data", async () => {
    const { child, event } = await voiceNoteEvent();

    const reading = event.audio?.read().catch((err: unknown) => err);
    await answerGetAttachment(child, (id) => child.answer(id, {}));

    expect(((await reading) as InboundAudioReadError).reason).toBe("no_data");
  });

  it("rejects invalid_base64 when the data is not base64", async () => {
    const { child, event } = await voiceNoteEvent();

    const reading = event.audio?.read().catch((err: unknown) => err);
    await answerGetAttachment(child, (id) => child.answer(id, { data: "not base64!" }));

    expect(((await reading) as InboundAudioReadError).reason).toBe("invalid_base64");
  });

  it("rejects disconnected for a read after disconnect()", async () => {
    const { adapter, event } = await voiceNoteEvent();
    await adapter.disconnect();

    const error = await event.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("disconnected");
  });
});
