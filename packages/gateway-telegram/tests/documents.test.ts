/**
 * Files in both directions: an outbound `file` attachment goes out through `sendDocument`, and a
 * polled message's `document` reaches the handler as `event.files`, read on demand.
 *
 * Sends are spies on the bot's `api`; reads answer `getFile` through a transformer and stub
 * `fetch`, so nothing reaches api.telegram.org.
 */

import type { InputFile } from "grammy";
import type { Update } from "grammy/types";
import type {
  MessageEvent,
  OutboundAttachment,
  OutboundFileAttachment,
  OutboundMessage,
} from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";

const TOKEN = "123:fake-token";
const CHANNEL = { id: "100", type: "dm" } as const;
/** Bot API "Sending files": 50 MB for a file other than a photo. */
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;

const pdf = new TextEncoder().encode("%PDF-1.7 transcript");

function document(data: OutboundFileAttachment["data"] = pdf): OutboundFileAttachment {
  return { kind: "file", filename: "transcript.pdf", mediaType: "application/pdf", data };
}

function out(text: string, attachments: ReadonlyArray<OutboundAttachment>): OutboundMessage {
  return { channel: CHANNEL, text, attachments };
}

type Send = Mock<(...args: unknown[]) => Promise<{ message_id: number }>>;

describe("TelegramAdapter.sendMessage with a file attachment", () => {
  let adapter: TelegramAdapter;
  let sendDocument: Send;
  let sendPhoto: Send;
  let sendText: Send;

  beforeEach(() => {
    adapter = new TelegramAdapter({ token: "fake:token" });
    let nextId = 42;
    sendDocument = vi.fn(async () => ({ message_id: nextId++ }));
    sendPhoto = vi.fn(async () => ({ message_id: nextId++ }));
    sendText = vi.fn(async () => ({ message_id: nextId++ }));
    const api = adapter.getBot().api;
    vi.spyOn(api, "sendDocument").mockImplementation(sendDocument as never);
    vi.spyOn(api, "sendPhoto").mockImplementation(sendPhoto as never);
    vi.spyOn(api, "sendMessage").mockImplementation(sendText as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
    vi.restoreAllMocks();
  });

  it("sends the file through sendDocument with its name and the text as caption", async () => {
    const result = await adapter.sendMessage(out("your transcript", [document()]));

    expect(result).toEqual({ ok: true, messageId: "42" });
    const [chatId, file, options] = sendDocument.mock.calls[0] as [number, InputFile, object];
    expect(chatId).toBe(100);
    expect(file.filename).toBe("transcript.pdf");
    expect(await file.toRaw()).toEqual(pdf);
    expect(options).toEqual({ caption: "your transcript" });
    expect(sendText).not.toHaveBeenCalled();
  });

  it("reads a Blob source before sending it", async () => {
    await adapter.sendMessage(out("", [document(new Blob([pdf]))]));

    const [, file] = sendDocument.mock.calls[0] as [number, InputFile];
    expect(Array.from((await file.toRaw()) as Uint8Array)).toEqual(Array.from(pdf));
  });

  it("sends an image and a file in order, the caption on the first", async () => {
    const image: OutboundAttachment = { kind: "image", mediaType: "image/png", data: pdf };
    const result = await adapter.sendMessage(out("both", [image, document()]));

    expect(result).toEqual({ ok: true, messageId: "43" });
    expect(sendPhoto.mock.calls[0]?.[2]).toEqual({ caption: "both" });
    expect(sendDocument.mock.calls[0]?.[2]).toEqual({});
  });

  it("refuses a file over 50 MiB as attachment_too_large with no request", async () => {
    const big = { size: MAX_DOCUMENT_BYTES + 1, stream: () => new ReadableStream<Uint8Array>() };
    const result = await adapter.sendMessage(out("big", [document(big)]));

    expect(result.error?.code).toBe("attachment_too_large");
    expect(sendDocument).not.toHaveBeenCalled();
  });

  it("refuses a file without a filename as invalid_attachment with no request", async () => {
    const unnamed = { ...document(), filename: "" };
    const result = await adapter.sendMessage(out("x", [unnamed]));

    expect(result.error?.code).toBe("invalid_attachment");
    expect(sendDocument).not.toHaveBeenCalled();
  });

  it("sends nothing when a later file's source fails to read", async () => {
    const image: OutboundAttachment = { kind: "image", mediaType: "image/png", data: pdf };
    const broken = {
      size: 3,
      stream: () =>
        new ReadableStream<Uint8Array>({
          pull() {
            throw new Error("gone");
          },
        }),
    };
    const result = await adapter.sendMessage(out("x", [image, document(broken)]));

    expect(result.error).toEqual({
      code: "invalid_attachment",
      message: 'file "transcript.pdf" could not be read: gone',
    });
    expect(sendPhoto).not.toHaveBeenCalled();
    expect(sendDocument).not.toHaveBeenCalled();
  });

  it("declares file among its attachment kinds with a 50 MiB limit", () => {
    expect(adapter.capabilities.attachments).toEqual(["image", "audio", "video", "file"]);
    expect(adapter.capabilities.files).toEqual({ maxBytes: MAX_DOCUMENT_BYTES });
  });
});

describe("TelegramAdapter reads a polled document", () => {
  let adapter: TelegramAdapter;
  let events: MessageEvent[];
  let getFile: Mock<(fileId: string) => Promise<object>>;
  let fetchSpy: Mock<(url: string) => Promise<Response>>;

  function documentUpdate(fields: Record<string, unknown>): Update {
    return {
      update_id: 1,
      message: {
        message_id: 7,
        date: 0,
        chat: { id: 100, type: "private", first_name: "u" },
        from: { id: 100, is_bot: false, first_name: "u" },
        caption: "summarise this",
        document: { file_unique_id: "u", ...fields },
      },
    } as unknown as Update;
  }

  beforeEach(() => {
    adapter = new TelegramAdapter({ token: TOKEN });
    adapter.getBot().botInfo = { id: 1, is_bot: true, first_name: "bot", username: "b" } as never;
    getFile = vi.fn(async (fileId: string) => ({
      file_id: fileId,
      file_unique_id: "u",
      file_path: `documents/${fileId}.pdf`,
    }));
    adapter.getBot().api.config.use(async (_prev, method, payload) => {
      if (method !== "getFile") throw new Error(`unexpected Bot API call: ${method}`);
      return { ok: true, result: await getFile((payload as { file_id: string }).file_id) } as never;
    });
    fetchSpy = vi.fn(async () => new Response(pdf, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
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

  it("exposes the document as files with its name, media type and size, fetched on read", async () => {
    await adapter.getBot().handleUpdate(
      documentUpdate({
        file_id: "d1",
        file_name: "report.pdf",
        mime_type: "application/pdf",
        file_size: pdf.length,
      }),
    );

    const file = events[0]?.files?.[0];
    expect(events[0]?.text).toBe("summarise this");
    expect(file?.filename).toBe("report.pdf");
    expect(file?.mediaType).toBe("application/pdf");
    expect(file?.size).toBe(pdf.length);
    expect(getFile).not.toHaveBeenCalled();
    const bytes = await file?.read();
    expect(bytes).toEqual(pdf);
    expect(await file?.read()).toBe(bytes);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      `https://api.telegram.org/file/bot${TOKEN}/documents/d1.pdf`,
    );
  });

  it("defaults the media type to application/octet-stream", async () => {
    await adapter.getBot().handleUpdate(documentUpdate({ file_id: "d2" }));

    expect(events[0]?.files?.[0]?.mediaType).toBe("application/octet-stream");
  });

  it("rejects the read of a document over 20 MB without a request, naming no token", async () => {
    await adapter
      .getBot()
      .handleUpdate(documentUpdate({ file_id: "d3", file_size: 20 * 1024 * 1024 + 1 }));

    const read = events[0]?.files?.[0]?.read();
    await expect(read).rejects.toThrow("document not read: too_large");
    await expect(read).rejects.not.toThrow(TOKEN);
    expect(getFile).not.toHaveBeenCalled();
  });

  it("leaves files absent on a message without a document", async () => {
    await adapter.getBot().handleUpdate({
      update_id: 2,
      message: {
        message_id: 8,
        date: 0,
        chat: { id: 100, type: "private", first_name: "u" },
        from: { id: 100, is_bot: false, first_name: "u" },
        text: "hi",
      },
    } as unknown as Update);

    expect(events[0]?.files).toBeUndefined();
  });
});
