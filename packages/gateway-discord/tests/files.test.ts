/**
 * Files on Discord: outbound attachments ride as multipart files on a message (discord.js
 * `send({ files })`), and an inbound message's attachments are exposed on demand.
 *
 * The channel is a fake returned by a spy on `client.channels.fetch`, and the CDN download goes
 * through the adapter's `fetch` option, so nothing reaches Discord.
 */

import { DiscordAPIError, Events } from "discord.js";
import type { MessageEvent, OutboundFileAttachment, OutboundMessage } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DiscordAdapter } from "../src/adapter.js";
import { DISCORD_MAX_MESSAGE } from "../src/split.js";

const pdf = new TextEncoder().encode("%PDF-1.7 transcript");

interface SentInput {
  content?: string;
  reply?: unknown;
  files?: Array<{ attachment: Buffer; name: string }>;
}

function file(data: OutboundFileAttachment["data"] = pdf): OutboundFileAttachment {
  return { kind: "file", filename: "transcript.pdf", mediaType: "application/pdf", data };
}

function out(extra: Partial<OutboundMessage>): OutboundMessage {
  return { channel: { id: "c1", type: "group" }, text: "", ...extra };
}

describe("DiscordAdapter.sendMessage with attachments", () => {
  let adapter: DiscordAdapter;
  let sent: SentInput[];
  let send: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    adapter = new DiscordAdapter({ token: "t" });
    sent = [];
    send = vi.fn(async (input: SentInput) => {
      sent.push(input);
      return { id: `m${sent.length}` };
    });
    vi.spyOn(adapter.getBot().channels, "fetch").mockResolvedValue({ send } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the file as a multipart attachment on the message carrying the text", async () => {
    const result = await adapter.sendMessage(
      out({ text: "your transcript", attachments: [file()] }),
    );

    expect(result).toEqual({ ok: true, messageId: "m1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content).toBe("your transcript");
    expect(sent[0]?.files?.map((f) => f.name)).toEqual(["transcript.pdf"]);
    expect([...(sent[0]?.files?.[0]?.attachment ?? [])]).toEqual([...pdf]);
  });

  it("sends the files alone, with no content, when the text is empty", async () => {
    await adapter.sendMessage(out({ attachments: [file(new Blob([pdf]))] }));

    expect(sent).toEqual([{ files: [{ attachment: expect.any(Buffer), name: "transcript.pdf" }] }]);
  });

  it("puts the files on the last message of a split text and the reply on the first", async () => {
    await adapter.sendMessage(
      out({ text: "a".repeat(DISCORD_MAX_MESSAGE + 5), replyTo: "r1", attachments: [file()] }),
    );

    expect(sent).toHaveLength(2);
    expect(sent[0]?.reply).toEqual({ messageReference: "r1" });
    expect(sent[0]?.files).toBeUndefined();
    expect(sent[1]?.reply).toBeUndefined();
    expect(sent[1]?.files).toHaveLength(1);
  });

  it("names an unnamed image by kind and position", async () => {
    await adapter.sendMessage(
      out({ attachments: [{ kind: "image", mediaType: "image/png", data: new Uint8Array([1]) }] }),
    );

    expect(sent[0]?.files?.[0]?.name).toBe("image-1.png");
  });

  it("refuses a file over 20 MiB as attachment_too_large with no request", async () => {
    const big = { size: 20 * 1024 * 1024 + 1, stream: () => new ReadableStream<Uint8Array>() };

    const result = await adapter.sendMessage(out({ attachments: [file(big)] }));

    expect(result.error?.code).toBe("attachment_too_large");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses more than ten attachments as invalid_attachment with no request", async () => {
    const result = await adapter.sendMessage(
      out({ attachments: Array.from({ length: 11 }, () => file()) }),
    );

    expect(result.error?.code).toBe("invalid_attachment");
    expect(send).not.toHaveBeenCalled();
  });

  it("answers Discord's 40005 as attachment_too_large", async () => {
    send.mockRejectedValueOnce(
      new DiscordAPIError(
        { code: 40005, message: "Request entity too large" },
        40005,
        413,
        "POST",
        "/channels/c1/messages",
        {},
      ),
    );

    const result = await adapter.sendMessage(out({ attachments: [file()] }));

    expect(result.error).toEqual({
      code: "attachment_too_large",
      message: "Request entity too large",
      platformCode: "40005",
    });
  });

  it("reports image, audio and file attachments with the 20 MiB file limit", () => {
    expect(adapter.capabilities.attachments).toEqual(["image", "audio", "file"]);
    expect(adapter.capabilities.files).toEqual({ maxBytes: 20 * 1024 * 1024 });
  });
});

describe("DiscordAdapter inbound attachments", () => {
  const fetchMock = vi.fn(async (_url: string) => new Response(pdf, { status: 200 }));

  afterEach(() => {
    fetchMock.mockClear();
  });

  function deliver(attachments: Array<Record<string, unknown>>) {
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
      content: "summarise this",
      createdTimestamp: 1,
      reference: null,
      author: { id: "u1", bot: false, username: "alice", globalName: null },
      channel: { id: "c1", isThread: () => false },
      mentions: { users: new Map() },
      attachments: new Map(attachments.map((a) => [a.id as string, a])),
    } as never);
    return delivered;
  }

  it("exposes a document as files and downloads it from the CDN once, on read", async () => {
    const delivered = deliver([
      {
        id: "a1",
        url: "https://cdn.discordapp.com/attachments/c1/a1/report.pdf?ex=1",
        name: "report.pdf",
        contentType: "application/pdf",
        size: pdf.length,
      },
    ]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    const document = delivered[0]?.files?.[0];
    expect(document?.filename).toBe("report.pdf");
    expect(document?.mediaType).toBe("application/pdf");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await document?.read()).toEqual(pdf);
    await document?.read();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("exposes an image attachment as images", async () => {
    const delivered = deliver([
      {
        id: "a2",
        url: "https://cdn.discordapp.com/a2.png",
        name: "a.png",
        contentType: "image/png",
      },
    ]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    expect(delivered[0]?.images).toHaveLength(1);
    expect(delivered[0]?.files).toBeUndefined();
  });

  it("rejects the read of an attachment not on Discord's CDN without a request", async () => {
    const delivered = deliver([{ id: "a3", url: "https://example.com/x.pdf", name: "x.pdf" }]);
    await vi.waitFor(() => expect(delivered).toHaveLength(1));

    await expect(delivered[0]?.files?.[0]?.read()).rejects.toThrow(
      "attachment not read: a3 is not on Discord's CDN",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
