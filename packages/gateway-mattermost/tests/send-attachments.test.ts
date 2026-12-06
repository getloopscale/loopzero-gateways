import type { OutboundAttachment, OutboundFileAttachment, OutboundMessage } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { MattermostAdapter } from "../src/adapter.js";
import { MAX_FILES_PER_POST } from "../src/send-files.js";

interface Upload {
  readonly channelId: string;
  readonly name: string;
  readonly type: string;
  readonly bytes: number[];
}

interface Post {
  readonly channel_id: string;
  readonly message: string;
  readonly root_id?: string;
  readonly file_ids?: string[];
}

function connected(fail: { upload?: number; post?: boolean } = {}) {
  const uploads: Upload[] = [];
  const posts: Post[] = [];
  const adapter = new MattermostAdapter({ baseUrl: "https://mm.example.org", accessToken: "tok" });
  const handle = {
    botUserId: "u-bot",
    botUsername: "loopzero",
    channelCache: new Map(),
    client: {
      async uploadFile(form: FormData) {
        if (fail.upload === uploads.length + 1) {
          throw Object.assign(new Error("file too large"), { status_code: 413 });
        }
        const file = form.get("files") as File;
        uploads.push({
          channelId: String(form.get("channel_id")),
          name: file.name,
          type: file.type,
          bytes: [...new Uint8Array(await file.arrayBuffer())],
        });
        return { file_infos: [{ id: `file-${uploads.length}` }] };
      },
      async createPost(post: Post) {
        if (fail.post === true) throw Object.assign(new Error("forbidden"), { status_code: 403 });
        posts.push(post);
        return { id: `post-${posts.length}` };
      },
    },
  };
  (adapter as unknown as { handle: unknown }).handle = handle;
  (adapter as unknown as { connected: boolean }).connected = true;
  return { adapter, uploads, posts };
}

const image = (byte = 1): OutboundAttachment => ({
  kind: "image",
  mediaType: "image/png",
  data: new Uint8Array([byte, 2, 3]),
});
const audio: OutboundAttachment = {
  kind: "audio",
  mediaType: "audio/ogg",
  data: new Uint8Array([9, 8]),
  filename: "reply.ogg",
};

const out = (extra: Partial<OutboundMessage>): OutboundMessage => ({
  channel: { id: "c1", type: "dm" },
  text: "",
  ...extra,
});

describe("MattermostAdapter attachments", () => {
  it("declares that it sends images, audio and files of up to 100 MiB", () => {
    const { adapter } = connected();
    expect(adapter.supportsAttachments).toBe(true);
    expect(adapter.capabilities.attachments).toEqual(["image", "audio", "file"]);
    expect(adapter.capabilities.files).toEqual({ maxBytes: 100 * 1024 * 1024 });
  });

  it("uploads each attachment to the channel and posts the text with their file ids, in order", async () => {
    const { adapter, uploads, posts } = connected();
    const result = await adapter.sendMessage(
      out({ text: "here you go", attachments: [image(), audio] }),
    );
    expect(result).toEqual({ ok: true, messageId: "post-1" });
    expect(uploads).toEqual([
      { channelId: "c1", name: "image-1.png", type: "image/png", bytes: [1, 2, 3] },
      { channelId: "c1", name: "reply.ogg", type: "audio/ogg", bytes: [9, 8] },
    ]);
    expect(posts).toEqual([
      { channel_id: "c1", message: "here you go", file_ids: ["file-1", "file-2"] },
    ]);
  });

  it("posts attachments with no text", async () => {
    const { adapter, posts } = connected();
    const result = await adapter.sendMessage(out({ attachments: [image()] }));
    expect(result.ok).toBe(true);
    expect(posts).toEqual([{ channel_id: "c1", message: "", file_ids: ["file-1"] }]);
  });

  it("keeps a thread reply in its thread", async () => {
    const { adapter, posts } = connected();
    await adapter.sendMessage(
      out({
        channel: { id: "c1", type: "thread", topicId: "root-9" },
        text: "t",
        attachments: [image()],
      }),
    );
    expect(posts[0]).toMatchObject({ root_id: "root-9", file_ids: ["file-1"] });
  });

  it("puts the files on the last post of a text that takes more than one", async () => {
    const { adapter, posts } = connected();
    const long = `${"a".repeat(16_000)}\n\n${"b".repeat(16_000)}`;
    const result = await adapter.sendMessage(out({ text: long, attachments: [image()] }));
    expect(posts.length).toBeGreaterThan(1);
    expect(posts.slice(0, -1).every((post) => post.file_ids === undefined)).toBe(true);
    expect(posts.at(-1)?.file_ids).toEqual(["file-1"]);
    expect(result).toEqual({ ok: true, messageId: `post-${posts.length}` });
  });

  it("sends more files than one post takes as further posts, none of them dropped", async () => {
    const { adapter, posts, uploads } = connected();
    const many = Array.from({ length: MAX_FILES_PER_POST + 2 }, (_, index) => image(index));
    const result = await adapter.sendMessage(out({ text: "album", attachments: many }));
    expect(uploads).toHaveLength(MAX_FILES_PER_POST + 2);
    expect(posts.map((post) => [post.message, post.file_ids?.length])).toEqual([
      ["album", MAX_FILES_PER_POST],
      ["", 2],
    ]);
    expect(result).toEqual({ ok: true, messageId: "post-2" });
  });

  it("posts nothing when an upload fails, and answers the mapped error", async () => {
    const { adapter, posts } = connected({ upload: 2 });
    const result = await adapter.sendMessage(out({ text: "x", attachments: [image(), audio] }));
    expect(result.ok).toBe(false);
    expect(posts).toEqual([]);
  });

  it("refuses an empty attachment before any request", async () => {
    const { adapter, uploads } = connected();
    const empty: OutboundAttachment = {
      kind: "image",
      mediaType: "image/png",
      data: new Uint8Array(),
    };
    const result = await adapter.sendMessage(out({ attachments: [image(), empty] }));
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_attachment" } });
    expect(uploads).toEqual([]);
  });

  it("answers not_connected before any upload", async () => {
    const adapter = new MattermostAdapter({
      baseUrl: "https://mm.example.org",
      accessToken: "tok",
    });
    const result = await adapter.sendMessage(out({ attachments: [image()] }));
    expect(result).toMatchObject({ ok: false, error: { code: "not_connected" } });
  });
});

const csvBytes = new TextEncoder().encode("a,b\n1,2\n");
const file = (data: OutboundFileAttachment["data"] = csvBytes): OutboundFileAttachment => ({
  kind: "file",
  filename: "export.csv",
  mediaType: "text/csv",
  data,
});

describe("MattermostAdapter file attachments", () => {
  it("uploads a file under its own name and media type and posts it with the text", async () => {
    const { adapter, uploads, posts } = connected();
    const result = await adapter.sendMessage(out({ text: "your export", attachments: [file()] }));

    expect(result).toEqual({ ok: true, messageId: "post-1" });
    expect(uploads).toEqual([
      { channelId: "c1", name: "export.csv", type: "text/csv", bytes: [...csvBytes] },
    ]);
    expect(posts).toEqual([{ channel_id: "c1", message: "your export", file_ids: ["file-1"] }]);
  });

  it("reads a Blob source before uploading it", async () => {
    const { adapter, uploads } = connected();
    await adapter.sendMessage(out({ attachments: [file(new Blob([csvBytes]))] }));

    expect(uploads[0]?.bytes).toEqual([...csvBytes]);
  });

  it("refuses a file over 100 MiB as attachment_too_large before any request", async () => {
    const { adapter, uploads, posts } = connected();
    const big = { size: 100 * 1024 * 1024 + 1, stream: () => new ReadableStream<Uint8Array>() };
    const result = await adapter.sendMessage(out({ attachments: [file(big)] }));

    expect(result.error?.code).toBe("attachment_too_large");
    expect(uploads).toEqual([]);
    expect(posts).toEqual([]);
  });

  it("answers a server's 413 on upload as attachment_too_large, posting nothing", async () => {
    const { adapter, posts } = connected({ upload: 1 });
    const result = await adapter.sendMessage(out({ text: "x", attachments: [file()] }));

    expect(result.error?.code).toBe("attachment_too_large");
    expect(posts).toEqual([]);
  });

  it("uploads nothing when a file's source fails to read", async () => {
    const { adapter, uploads, posts } = connected();
    const broken = {
      size: 3,
      stream: () =>
        new ReadableStream<Uint8Array>({
          pull() {
            throw new Error("gone");
          },
        }),
    };
    const result = await adapter.sendMessage(out({ attachments: [image(), file(broken)] }));

    expect(result.error).toEqual({
      code: "invalid_attachment",
      message: 'file "export.csv" could not be read: gone',
    });
    expect(uploads).toEqual([]);
    expect(posts).toEqual([]);
  });
});
