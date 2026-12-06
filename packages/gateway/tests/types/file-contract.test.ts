/**
 * An outbound message may carry a file (a document with a name), an adapter declares whether and how
 * large a file it sends, and an inbound event may carry documents read on demand.
 *
 * The type half is checked by `tsc --noEmit`, which the package's `test` script runs before vitest.
 */

import { openAsBlob } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type {
  FileUploadCapability,
  OutboundAttachment,
  OutboundFileAttachment,
  OutboundFileSource,
  SendResult,
} from "../../src/adapter/base.js";
import {
  fileAttachmentSize,
  mediaTypeAccepted,
  readFileAttachment,
  refuseFileAttachment,
  refuseUnsupportedAttachments,
} from "../../src/delivery/attachments.js";
import { DeliveryRouter } from "../../src/delivery/router.js";
import type { InboundFile, MessageEvent } from "../../src/index.js";
import { GatewayRunner } from "../../src/runner/gateway-runner.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

const csv = new TextEncoder().encode("name,count\nalpha,1\n");

function fileOf(data: OutboundFileAttachment["data"], extra: Partial<OutboundFileAttachment> = {}) {
  return {
    kind: "file",
    filename: "report.csv",
    mediaType: "text/csv",
    data,
    ...extra,
  } satisfies OutboundFileAttachment;
}

/** A source that yields `chunks` and declares `size`, as a `Blob` would. */
function sourceOf(chunks: Uint8Array[], size: number): OutboundFileSource {
  return {
    size,
    stream: () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
  };
}

/** A mock that sends images and files of up to 1 KiB. */
class FileSendingMockAdapter extends MockAdapter {
  override readonly supportsAttachments = true;
  override readonly fileUpload: FileUploadCapability = { maxBytes: 1024 };
}

/** A mock that sends attachments but never declared files, like every adapter before them. */
class ImageOnlyMockAdapter extends MockAdapter {
  override readonly supportsAttachments = true;
}

const capability: FileUploadCapability = { maxBytes: 64 };

describe("the file attachment type", () => {
  it("accepts bytes or a Blob as data and requires a filename", () => {
    const fromBytes: OutboundAttachment = fileOf(csv);
    const fromBlob: OutboundAttachment = fileOf(new Blob([csv], { type: "text/csv" }));
    // @ts-expect-error -- a file attachment must carry a filename
    const unnamed: OutboundAttachment = { kind: "file", mediaType: "text/csv", data: csv };

    expect(fromBytes.kind).toBe("file");
    expect(fromBlob.kind).toBe("file");
    expect(unnamed.kind).toBe("file");
  });

  it("an inbound event may carry files read on demand, each with a name and media type", async () => {
    let reads = 0;
    const file: InboundFile = {
      read: async () => {
        reads += 1;
        return csv;
      },
      mediaType: "text/csv",
      filename: "report.csv",
      size: csv.length,
    };
    const event: MessageEvent = {
      id: "tg-1",
      platform: "telegram",
      sender: { id: "100" },
      channel: { id: "1", type: "dm" },
      text: "",
      receivedAt: 0,
      files: [file],
      telegram: { chatId: 1, messageId: 1, raw: {} },
    };

    expect(reads).toBe(0);
    expect(await event.files?.[0]?.read()).toBe(csv);
    expect(event.files?.[0]?.filename).toBe("report.csv");
  });
});

describe("capabilities.files", () => {
  it("lists file among the attachment kinds when the adapter declares fileUpload", () => {
    const c = new FileSendingMockAdapter().capabilities;

    expect(c.attachments).toEqual(["image", "file"]);
    expect(c.files).toEqual({ maxBytes: 1024 });
  });

  it("leaves file out, and files absent, on an adapter that does not declare fileUpload", () => {
    const c = new ImageOnlyMockAdapter().capabilities;

    expect(c.attachments).toEqual(["image"]);
    expect("files" in c).toBe(false);
  });

  it("ignores fileUpload on an adapter whose supportsAttachments is false", () => {
    class DeclaresOnly extends MockAdapter {
      override readonly fileUpload: FileUploadCapability = { maxBytes: 1024 };
    }
    const c = new DeclaresOnly().capabilities;

    expect(c.attachments).toEqual([]);
    expect("files" in c).toBe(false);
  });
});

describe("refuseUnsupportedAttachments with a file", () => {
  const outbound = (attachment: OutboundAttachment) => ({
    channel: { id: "1", type: "dm" as const },
    text: "here",
    attachments: [attachment],
  });

  it("refuses a file for an adapter that sends attachments but no files", () => {
    const refused = refuseUnsupportedAttachments(new ImageOnlyMockAdapter(), outbound(fileOf(csv)));

    expect(refused?.error?.code).toBe("attachments_unsupported");
    expect(refused?.error?.message).toBe("telegram adapter cannot send files");
  });

  it("still lets an image through to an adapter that sends attachments but no files", () => {
    const image: OutboundAttachment = { kind: "image", mediaType: "image/png", data: csv };

    expect(refuseUnsupportedAttachments(new ImageOnlyMockAdapter(), outbound(image))).toBe(
      undefined,
    );
  });

  it("refuses a file over the adapter's maxBytes as attachment_too_large", () => {
    const big = fileOf(new Uint8Array(1025));
    const refused = refuseUnsupportedAttachments(new FileSendingMockAdapter(), outbound(big));

    expect(refused?.error?.code).toBe("attachment_too_large");
  });

  it("passes a file within the adapter's limits", () => {
    expect(
      refuseUnsupportedAttachments(new FileSendingMockAdapter(), outbound(fileOf(csv))),
    ).toBeUndefined();
  });
});

describe("refuseFileAttachment", () => {
  it("refuses an empty filename as invalid_attachment", () => {
    expect(
      refuseFileAttachment(fileOf(csv, { filename: " " }), capability, "slack")?.error,
    ).toEqual({ code: "invalid_attachment", message: "a file attachment has no filename" });
  });

  it("refuses empty data as invalid_attachment", () => {
    expect(refuseFileAttachment(fileOf(new Uint8Array(0)), capability, "slack")?.error?.code).toBe(
      "invalid_attachment",
    );
  });

  it("refuses data that is neither bytes nor a source", () => {
    const odd = fileOf("text" as unknown as Uint8Array);

    expect(refuseFileAttachment(odd, capability, "slack")?.error?.code).toBe("invalid_attachment");
  });

  it("refuses a media type outside mediaTypes as attachments_unsupported", () => {
    const refused = refuseFileAttachment(
      fileOf(csv),
      { maxBytes: 64, mediaTypes: ["video/mp4"] },
      "x",
    );

    expect(refused?.error).toEqual({
      code: "attachments_unsupported",
      message: 'x adapter cannot send a file of media type "text/csv"',
    });
  });

  it("refuses a source whose declared size is over maxBytes, before reading it", () => {
    let opened = false;
    const source: OutboundFileSource = {
      size: 65,
      stream: () => {
        opened = true;
        return new ReadableStream();
      },
    };
    const refused = refuseFileAttachment(fileOf(source), capability, "discord");

    expect(refused?.error?.code).toBe("attachment_too_large");
    expect(refused?.error?.message).toBe('file "report.csv" is 65 bytes; discord takes at most 64');
    expect(opened).toBe(false);
  });
});

describe("mediaTypeAccepted", () => {
  it("matches exact types and whole-type wildcards without case, ignoring parameters", () => {
    expect(mediaTypeAccepted("Video/MP4", ["video/mp4"])).toBe(true);
    expect(mediaTypeAccepted("image/png", ["image/*"])).toBe(true);
    expect(mediaTypeAccepted("text/csv; charset=utf-8", ["text/csv"])).toBe(true);
    expect(mediaTypeAccepted("application/pdf", ["image/*", "video/mp4"])).toBe(false);
    expect(mediaTypeAccepted("application/pdf", undefined)).toBe(true);
  });
});

describe("readFileAttachment", () => {
  it("returns bytes already in memory as they are", async () => {
    const read = await readFileAttachment(fileOf(csv), 1024);

    expect(read).toEqual({ ok: true, bytes: csv });
    if (read.ok) expect(read.bytes).toBe(csv);
  });

  it("joins a source's chunks into one array", async () => {
    const read = await readFileAttachment(
      fileOf(sourceOf([csv.slice(0, 5), csv.slice(5)], csv.length)),
      1024,
    );

    expect(read.ok && Array.from(read.bytes)).toEqual(Array.from(csv));
  });

  it("reads a file on disk through fs.openAsBlob", async () => {
    const dir = await mkdtemp(join(tmpdir(), "file-contract-"));
    const path = join(dir, "report.csv");
    await writeFile(path, csv);
    const blob = await openAsBlob(path, { type: "text/csv" });
    const read = await readFileAttachment(fileOf(blob), 1024);

    expect(fileAttachmentSize(fileOf(blob))).toBe(csv.length);
    expect(read.ok && new TextDecoder().decode(read.bytes)).toBe("name,count\nalpha,1\n");
  });

  it("stops a source that passes maxBytes while it is read, whatever size it declared", async () => {
    const read = await readFileAttachment(
      fileOf(sourceOf([new Uint8Array(40), new Uint8Array(40)], 10)),
      64,
    );

    expect(read).toEqual({
      ok: false,
      error: {
        code: "attachment_too_large",
        message: 'file "report.csv" passed 64 bytes while being read',
      },
    });
  });

  it("refuses a source that ends at another length than it declared", async () => {
    const read = await readFileAttachment(fileOf(sourceOf([csv], csv.length + 1)), 1024);

    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe("invalid_attachment");
  });

  it("answers a stream that fails as invalid_attachment naming the cause", async () => {
    const failing: OutboundFileSource = {
      size: 3,
      stream: () =>
        new ReadableStream({
          pull() {
            throw new Error("disk went away");
          },
        }),
    };
    const read = await readFileAttachment(fileOf(failing), 1024);

    expect(read).toEqual({
      ok: false,
      error: {
        code: "invalid_attachment",
        message: 'file "report.csv" could not be read: disk went away',
      },
    });
  });

  it("refuses bytes in memory over maxBytes", async () => {
    const read = await readFileAttachment(fileOf(new Uint8Array(65)), 64);

    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe("attachment_too_large");
  });
});

describe("a file through the runner and the router", () => {
  const event: MessageEvent = {
    id: "tg-2",
    platform: "telegram",
    sender: { id: "100" },
    channel: { id: "1", type: "dm" },
    text: "export",
    receivedAt: 0,
    telegram: { chatId: 1, messageId: 2, raw: {} },
  };

  async function replyWith(adapter: MockAdapter, attachment: OutboundAttachment) {
    let result: SendResult | undefined;
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: async (_event, ctx) => {
        result = await ctx.reply("your export", { attachments: [attachment] });
      },
    });
    await runner.start();
    await adapter.emit(event);
    await runner.stop();
    return result;
  }

  it("a reply's file reaches sendMessage on an adapter that declares fileUpload", async () => {
    const adapter = new FileSendingMockAdapter();
    const file = fileOf(csv);
    const result = await replyWith(adapter, file);

    expect(result?.ok).toBe(true);
    expect(adapter.sent[0]?.attachments).toEqual([file]);
  });

  it("a reply's file is refused before sendMessage on an adapter without fileUpload", async () => {
    const adapter = new ImageOnlyMockAdapter();
    const result = await replyWith(adapter, fileOf(csv));

    expect(result?.error?.code).toBe("attachments_unsupported");
    expect(adapter.sendAttempts).toBe(0);
  });

  it("the router refuses an oversize file with no send", async () => {
    const adapter = new FileSendingMockAdapter();
    const router = new DeliveryRouter();
    router.register(adapter);
    const result = await router.send({
      platform: "telegram",
      channel: { id: "1", type: "dm" },
      text: "big",
      attachments: [fileOf(new Uint8Array(2048))],
    });

    expect(result.error?.code).toBe("attachment_too_large");
    expect(adapter.sendAttempts).toBe(0);
  });
});
