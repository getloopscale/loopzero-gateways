/**
 * Pictures and documents through the Baileys backend, in both directions.
 *
 * The envelopes carry the fields of WAProto's `IImageMessage`, `IDocumentMessage` and `IVideoMessage`
 * as Baileys 7.0.0-rc14 declares them (`WAProto/index.d.ts`); the contents sent are its
 * `AnyMediaMessageContent`.
 */
import type { AnyMessageContent, WAMessage } from "baileys";
import type { MessageEvent, OutboundAttachment } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { WhatsAppAdapter } from "../src/adapter.js";
import { WhatsAppBaileysBackend } from "../src/backend/baileys/index.js";
import type {
  BaileysContent,
  BaileysEventMap,
  BaileysSocketLike,
} from "../src/backend/baileys/socket.js";

const CHAT = "5511999999999";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

class FakeSocket implements BaileysSocketLike {
  readonly sent: { jid: string; content: AnyMessageContent; options?: unknown }[] = [];
  failAt = -1;
  downloads = 0;
  private readonly listeners = new Map<string, ((payload: never) => void)[]>();
  readonly ev = {
    on: <K extends keyof BaileysEventMap>(event: K, listener: (p: BaileysEventMap[K]) => void) => {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener as never]);
    },
  };
  async sendMessage(jid: string, content: BaileysContent, options?: { quoted?: unknown }) {
    if (this.sent.length === this.failAt) throw new Error("upload failed");
    this.sent.push({ jid, content, options });
    return { key: { id: `out-${this.sent.length}` } };
  }
  async downloadMedia(): Promise<ReadableStream<Uint8Array>> {
    this.downloads += 1;
    return new Response(PNG as Uint8Array<ArrayBuffer>).body as ReadableStream<Uint8Array>;
  }
  emit<K extends keyof BaileysEventMap>(event: K, payload: BaileysEventMap[K]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload as never);
  }
}

async function connected() {
  const socket = new FakeSocket();
  const adapter = new WhatsAppAdapter(
    new WhatsAppBaileysBackend({ sessionDir: "/tmp/unused", socketFactory: async () => socket }),
  );
  const events: MessageEvent[] = [];
  adapter.onInbound(async (event) => void events.push(event));
  const connecting = adapter.connect();
  await new Promise((resolve) => setImmediate(resolve));
  socket.emit("connection.update", { connection: "open" });
  expect(await connecting).toBe(true);
  const receive = async (message: WAMessage["message"]) => {
    const key = { remoteJid: `${CHAT}@s.whatsapp.net`, fromMe: false, id: `in-${events.length}` };
    const envelope = { key, messageTimestamp: 1_700_000_000, message };
    socket.emit("messages.upsert", { messages: [envelope], type: "notify" });
    await new Promise((resolve) => setImmediate(resolve));
    return events.at(-1);
  };
  const send = (text: string, attachments: OutboundAttachment[], replyTo?: string) =>
    adapter.sendMessage({ channel: { id: CHAT, type: "dm" }, text, attachments, replyTo });
  return { socket, adapter, events, receive, send };
}

const report: OutboundAttachment = {
  kind: "file",
  filename: "report.pdf",
  mediaType: "application/pdf",
  data: new Uint8Array([1, 2, 3]),
};
const chart: OutboundAttachment = { kind: "image", mediaType: "image/png", data: PNG };

describe("a picture or document somebody sends", () => {
  it("delivers a picture with its caption, and downloads it only when it is read", async () => {
    const { receive, socket } = await connected();
    const event = await receive({
      imageMessage: { mimetype: "image/png", caption: "what is this?", fileLength: PNG.length },
    });

    expect(event?.text).toBe("what is this?");
    expect(event?.images).toMatchObject([{ mediaType: "image/png", size: PNG.length }]);
    expect(event?.files).toBeUndefined();
    expect(socket.downloads).toBe(0);
    expect(await event?.images?.[0]?.read()).toEqual(PNG);
  });

  it("delivers a document with its name, also from the wrapper WhatsApp uses for a caption", async () => {
    const { receive } = await connected();
    const documentMessage = { mimetype: "text/csv", fileName: "sales.csv" };

    const bare = await receive({ documentMessage });
    expect(bare?.text).toBe("");
    expect(bare?.files).toMatchObject([{ mediaType: "text/csv", filename: "sales.csv" }]);

    const withCaption = await receive({
      documentWithCaptionMessage: {
        message: { documentMessage: { ...documentMessage, caption: "sum it" } },
      },
    });
    expect(withCaption?.text).toBe("sum it");
    expect(withCaption?.files).toMatchObject([{ filename: "sales.csv" }]);
  });

  it("delivers a video as a file", async () => {
    const { receive } = await connected();
    const event = await receive({ videoMessage: { mimetype: "video/mp4" } });
    expect(event?.files).toMatchObject([{ mediaType: "video/mp4" }]);
  });

  it("refuses to read a file over 20 MiB without downloading it", async () => {
    const { receive, socket } = await connected();
    const event = await receive({
      documentMessage: { fileName: "big.zip", fileLength: 20 * 1024 * 1024 + 1 },
    });
    await expect(event?.files?.[0]?.read()).rejects.toThrow("whatsapp file not read: too_large");
    expect(socket.downloads).toBe(0);
  });
});

describe("a picture or document the bot sends", () => {
  it("declares both kinds", async () => {
    const { adapter } = await connected();
    expect(adapter.capabilities.attachments).toEqual(["image", "file"]);
    expect(adapter.capabilities.files).toEqual({ maxBytes: 100 * 1024 * 1024 });
  });

  it("sends one document in one message, with the text as its caption and the quote", async () => {
    const { send, receive, socket } = await connected();
    await receive({ conversation: "make me a report" });

    expect(await send("Here it is.", [report], "in-0")).toEqual({ ok: true, messageId: "out-1" });
    expect(socket.sent).toMatchObject([
      {
        jid: `${CHAT}@s.whatsapp.net`,
        content: {
          document: Buffer.from([1, 2, 3]),
          mimetype: "application/pdf",
          fileName: "report.pdf",
          caption: "Here it is.",
        },
        options: { quoted: { key: { id: "in-0" } } },
      },
    ]);
  });

  it("sends a picture as a picture, with no caption when there is no text", async () => {
    const { send, socket } = await connected();
    await send("", [chart]);
    expect(socket.sent[0]?.content).toEqual({ image: Buffer.from(PNG), mimetype: "image/png" });
  });

  it("sends the text first when there are several attachments or it is too long for a caption", async () => {
    const { send, socket } = await connected();
    await send("Both files.", [chart, report]);
    expect(socket.sent.map(({ content }) => Object.keys(content)[0])).toEqual([
      "text",
      "image",
      "document",
    ]);
    socket.sent.length = 0;
    await send("a".repeat(1025), [report]);
    expect(socket.sent.map(({ content }) => Object.keys(content)[0])).toEqual(["text", "document"]);
  });

  it("says which send failed instead of reporting success", async () => {
    const { send, socket } = await connected();
    socket.failAt = 0;
    const result = await send("Here it is.", [report]);
    expect(result).toMatchObject({ ok: false, error: { message: "upload failed" } });
  });

  it("sends nothing when one of the attachments cannot go out", async () => {
    const { send, socket } = await connected();
    const clip: OutboundAttachment = { kind: "audio", mediaType: "audio/ogg", data: PNG };
    const empty: OutboundAttachment = { ...chart, data: new Uint8Array() } as OutboundAttachment;
    expect((await send("x", [report, clip])).error?.code).toBe("attachments_unsupported");
    expect((await send("x", [report, empty])).error?.code).toBe("invalid_attachment");
    expect(socket.sent).toEqual([]);
  });
});
