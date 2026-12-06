/**
 * Audio on Discord (row H-2): the first audio attachment of an inbound message, or the attachment
 * of a voice message, becomes `event.audio`, read on demand from Discord's CDN.
 *
 * The attachments are built as the gateway sends them, typed by `APIAttachment` from
 * discord-api-types, and turned into real discord.js `Attachment` objects, so a rename on either
 * side fails `tsc` or these tests. The voice message follows Discord's documented shape
 * (https://docs.discord.com/developers/resources/message, read 2026-12-01): the
 * `IS_VOICE_MESSAGE` flag on the message, `duration_secs` and `waveform` on the attachment, Opus in
 * an Ogg container. No account could send a real voice message to record one here.
 */

import {
  type APIAttachment,
  Attachment,
  Events,
  MessageFlags,
  MessageFlagsBitField,
} from "discord.js";
import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DiscordAdapter } from "../src/adapter.js";

const ogg = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0, 2, 1, 2, 3]);

/** A real discord.js `Attachment` from the gateway payload; its constructor is not public. */
function attachment(data: APIAttachment): Attachment {
  return new (Attachment as unknown as new (raw: APIAttachment) => Attachment)(data);
}

const voiceMessageAttachment: APIAttachment = {
  id: "1311000000000000001",
  filename: "voice-message.ogg",
  size: ogg.length,
  url: "https://cdn.discordapp.com/attachments/c1/1311000000000000001/voice-message.ogg?ex=1",
  proxy_url: "https://media.discordapp.net/attachments/c1/1311000000000000001/voice-message.ogg",
  content_type: "audio/ogg",
  duration_secs: 4.48,
  waveform: "AAAAAAAAAAAA",
};

const fetchMock = vi.fn(async (_url: string, _init: { signal: AbortSignal }) => new Response(ogg));

afterEach(() => {
  fetchMock.mockClear();
});

function deliver(attachments: Attachment[], flags = new MessageFlagsBitField()) {
  const adapter = new DiscordAdapter({
    token: "t",
    requireMention: false,
    fetch: fetchMock as unknown as typeof fetch,
  });
  const delivered: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    delivered.push(event);
  });
  adapter.getBot().emit(Events.MessageCreate, {
    id: "m1",
    channelId: "c1",
    guildId: null,
    content: "",
    createdTimestamp: 1,
    reference: null,
    flags,
    author: { id: "u1", bot: false, username: "alice", globalName: null },
    channel: { id: "c1", isThread: () => false },
    mentions: { users: new Map() },
    attachments: new Map(attachments.map((a) => [a.id, a])),
  } as never);
  return delivered;
}

describe("DiscordAdapter inbound audio", () => {
  it("hands a voice message's attachment to the handler as event.audio, with its duration", async () => {
    const delivered = deliver(
      [attachment(voiceMessageAttachment)],
      new MessageFlagsBitField(MessageFlags.IsVoiceMessage),
    );
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    const audio = delivered[0]?.audio;
    expect(audio).toMatchObject({ mediaType: "audio/ogg", size: ogg.length, durationSeconds: 4 });
    expect(delivered[0]?.files).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the audio from the CDN once, on the first read()", async () => {
    const delivered = deliver(
      [attachment(voiceMessageAttachment)],
      new MessageFlagsBitField(MessageFlags.IsVoiceMessage),
    );
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    expect([...((await delivered[0]?.audio?.read()) ?? [])]).toEqual([...ogg]);
    await delivered[0]?.audio?.read();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(voiceMessageAttachment.url);
  });

  it("labels a voice message's attachment audio/ogg when Discord reported no content type", async () => {
    const { content_type: _omitted, ...untyped } = voiceMessageAttachment;
    const delivered = deliver(
      [attachment(untyped)],
      new MessageFlagsBitField(MessageFlags.IsVoiceMessage),
    );
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    expect(delivered[0]?.audio?.mediaType).toBe("audio/ogg");
  });

  it("takes an audio file sent without the voice flag by its content type", async () => {
    const delivered = deliver([
      attachment({
        id: "a1",
        filename: "report.pdf",
        size: 4,
        url: "https://cdn.discordapp.com/a1.pdf",
        proxy_url: "https://media.discordapp.net/a1.pdf",
        content_type: "application/pdf",
      }),
      attachment({
        id: "a2",
        filename: "song.mp3",
        size: 9,
        url: "https://cdn.discordapp.com/a2.mp3",
        proxy_url: "https://media.discordapp.net/a2.mp3",
        content_type: "audio/mpeg",
      }),
    ]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    expect(delivered[0]?.audio).toMatchObject({ mediaType: "audio/mpeg", durationSeconds: 0 });
    expect(delivered[0]?.files?.map((f) => f.filename)).toEqual(["report.pdf"]);
  });

  it("leaves audio absent for a message with no audio attachment", async () => {
    const delivered = deliver([
      attachment({
        id: "a1",
        filename: "clip.mp4",
        size: 4,
        url: "https://cdn.discordapp.com/a1.mp4",
        proxy_url: "https://media.discordapp.net/a1.mp4",
        content_type: "video/mp4",
      }),
    ]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    expect(delivered[0]?.audio).toBeUndefined();
    expect(delivered[0]?.files).toHaveLength(1);
  });

  it("rejects the read of audio not on Discord's CDN with untrusted_host and no request", async () => {
    const delivered = deliver([
      attachment({ ...voiceMessageAttachment, url: "https://example.com/voice.ogg?token=x" }),
    ]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    const error = await delivered[0]?.audio?.read().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).message).toBe("discord audio not read: untrusted_host");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an attachment reported over 20 MiB with too_large and no request", async () => {
    const delivered = deliver([
      attachment({ ...voiceMessageAttachment, size: 20 * 1024 * 1024 + 1 }),
    ]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    const error = await delivered[0]?.audio?.read().catch((cause: unknown) => cause);
    expect((error as InboundAudioReadError).reason).toBe("too_large");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
