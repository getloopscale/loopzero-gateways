/**
 * Files and images through the Matrix content repository.
 *
 * The homeserver is answered in-process through the adapter's `__fetch` seam, with bodies shaped
 * after the Client-Server API v1.19 (https://spec.matrix.org/v1.19/client-server-api/, read
 * 2026-12-01): the upload answer, the standard error body, `m.file` content and `EncryptedFile`.
 */

import type { MessageEvent, OutboundMessage } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { MatrixAdapter } from "../src/adapter.js";
import {
  AttachmentDecryptionError,
  decryptAttachment,
  type EncryptedFile,
} from "../src/attachment-crypto.js";
import type { MatrixSdkClient } from "../src/client.js";
import { MediaReadError } from "../src/media.js";
import { matrixEventToMessageEvent } from "../src/normalize.js";
import type { MatrixEventLike, MatrixRoomLike } from "../src/types.js";

/** Spec: the 200 answer of `POST /_matrix/media/v3/upload`. */
interface UploadResponse {
  readonly content_uri: string;
}

/** Spec: the standard error body ("Standard error response"). */
interface MatrixErrorBody {
  readonly errcode: string;
  readonly error?: string;
}

/** Spec: the content of an `m.file` room message. */
interface FileMessageContent {
  readonly msgtype: "m.file";
  readonly body: string;
  readonly filename?: string;
  readonly url?: string;
  readonly file?: EncryptedFile;
  readonly info?: { readonly mimetype?: string; readonly size?: number };
}

const HOMESERVER = "https://hs.example.org";
const TOKEN = "syt_secret_token";
const ROOM = "!room:example.org";

interface Request {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array | undefined;
}

function jsonResponse(status: number, body: UploadResponse | MatrixErrorBody): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A homeserver content repository: uploads answer `content_uri`s, downloads serve `stored`. */
function fakeHomeserver(options: { uploadAnswer?: () => Response } = {}) {
  const requests: Request[] = [];
  const stored = new Map<string, Uint8Array>();
  let next = 0;
  const upload = (body: Uint8Array | undefined): Response => {
    if (options.uploadAnswer !== undefined) return options.uploadAnswer();
    next += 1;
    const mediaId = `media${next}`;
    stored.set(mediaId, body ?? new Uint8Array());
    return jsonResponse(200, { content_uri: `mxc://example.org/${mediaId}` });
  };
  const download = (url: string): Response => {
    const match = /\/_matrix\/client\/v1\/media\/download\/example\.org\/([A-Za-z0-9_-]+)$/.exec(
      url,
    );
    const bytes = match === null ? undefined : stored.get(match[1] as string);
    if (bytes === undefined) return jsonResponse(404, { errcode: "M_NOT_FOUND" });
    return new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200 });
  };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = init.body instanceof Uint8Array ? new Uint8Array(init.body) : undefined;
    requests.push({
      url,
      method: init.method ?? "GET",
      headers: (init.headers ?? {}) as Record<string, string>,
      body,
    });
    return url.includes("/_matrix/media/v3/upload") ? upload(body) : download(url);
  };
  return { fetch, requests, stored };
}

interface SentEvent {
  readonly roomId: string;
  readonly kind: "text" | "message";
  readonly content: Record<string, unknown>;
}

function fakeClient(encrypted = false) {
  const sent: SentEvent[] = [];
  const client = {
    on() {},
    off() {},
    async whoami() {
      return { user_id: "@bot:example.org", device_id: "DEV" };
    },
    async startClient() {},
    stopClient() {},
    async sendTextMessage(roomId: string, text: string) {
      sent.push({ roomId, kind: "text", content: { body: text } });
      return { event_id: `$e${sent.length}` };
    },
    async sendMessage(roomId: string, content: Record<string, unknown>) {
      sent.push({ roomId, kind: "message", content });
      return { event_id: `$e${sent.length}` };
    },
    async getRoomIdForAlias(alias: string) {
      return { room_id: alias };
    },
    getRoom() {
      return null;
    },
    isRoomEncrypted() {
      return encrypted;
    },
    getUserId() {
      return "@bot:example.org";
    },
  } satisfies MatrixSdkClient;
  return { client, sent };
}

function adapterWith(
  server: ReturnType<typeof fakeHomeserver>,
  options: { encrypted?: boolean; encryption?: boolean; maxFileBytes?: number } = {},
) {
  const adapter = new MatrixAdapter({
    homeserverUrl: HOMESERVER,
    accessToken: TOKEN,
    userId: "@bot:example.org",
    __fetch: server.fetch,
    ...(options.encryption === true ? { encryption: { storeDir: "/tmp/never-opened" } } : {}),
    ...(options.maxFileBytes !== undefined ? { maxFileBytes: options.maxFileBytes } : {}),
  });
  const { client, sent } = fakeClient(options.encrypted === true);
  adapter._installClient(client);
  return { adapter, sent };
}

const PDF = new TextEncoder().encode("%PDF-1.7 a small document");

function withFile(text: string, data: Uint8Array | Blob = PDF): OutboundMessage {
  return {
    channel: { id: ROOM, type: "group" },
    text,
    attachments: [{ kind: "file", filename: "report.pdf", mediaType: "application/pdf", data }],
  };
}

describe("MatrixAdapter sending a file", () => {
  it("uploads the bytes and sends an m.file naming the mxc URI, file name, media type and size", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server);

    const result = await adapter.sendMessage(withFile(""));

    expect(result).toEqual({ ok: true, messageId: "$e1" });
    expect(server.requests).toHaveLength(1);
    const upload = server.requests[0] as Request;
    expect(upload.method).toBe("POST");
    expect(upload.url).toBe(`${HOMESERVER}/_matrix/media/v3/upload?filename=report.pdf`);
    expect(upload.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(upload.headers["content-type"]).toBe("application/pdf");
    expect(upload.body).toEqual(PDF);
    const expected: FileMessageContent = {
      msgtype: "m.file",
      body: "report.pdf",
      filename: "report.pdf",
      url: "mxc://example.org/media1",
      info: { mimetype: "application/pdf", size: PDF.length },
    };
    expect(sent).toEqual([{ roomId: ROOM, kind: "message", content: expected }]);
  });

  it("sends the text first and the file after it, answering the file's event id", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server);

    const result = await adapter.sendMessage(withFile("here is the transcript"));

    expect(sent.map((event) => event.kind)).toEqual(["text", "message"]);
    expect(sent[0]?.content.body).toBe("here is the transcript");
    expect(sent[1]?.content.msgtype).toBe("m.file");
    expect(result.messageId).toBe("$e2");
  });

  it("reads a file given as a Blob source", async () => {
    const server = fakeHomeserver();
    const { adapter } = adapterWith(server);

    const result = await adapter.sendMessage(withFile("", new Blob([PDF])));

    expect(result.ok).toBe(true);
    expect(server.requests[0]?.body).toEqual(PDF);
  });

  it("sends an image as m.image", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server);
    const png = new Uint8Array([137, 80, 78, 71]);

    await adapter.sendMessage({
      channel: { id: ROOM, type: "group" },
      text: "",
      attachments: [{ kind: "image", mediaType: "image/png", data: png }],
    });

    expect(sent[0]?.content).toMatchObject({
      msgtype: "m.image",
      body: "image-1.png",
      info: { mimetype: "image/png", size: 4 },
      url: "mxc://example.org/media1",
    });
  });

  it("refuses a file over maxFileBytes with attachment_too_large and makes no request", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server, { maxFileBytes: 10 });

    const result = await adapter.sendMessage(withFile("too big"));

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("attachment_too_large");
    expect(server.requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses audio with attachments_unsupported and makes no request", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server);

    const result = await adapter.sendMessage({
      channel: { id: ROOM, type: "dm" },
      text: "listen",
      attachments: [{ kind: "audio", mediaType: "audio/ogg", data: new Uint8Array([1]) }],
    });

    expect(result.error?.code).toBe("attachments_unsupported");
    expect(server.requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("answers the homeserver's M_TOO_LARGE as attachment_too_large and sends no event", async () => {
    const server = fakeHomeserver({
      uploadAnswer: () =>
        jsonResponse(413, { errcode: "M_TOO_LARGE", error: "Cannot upload files larger than 1mb" }),
    });
    const { adapter, sent } = adapterWith(server);

    const result = await adapter.sendMessage(withFile("with text"));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "attachment_too_large", platformCode: "M_TOO_LARGE" },
    });
    expect(result.error?.message).toContain("Cannot upload files larger than 1mb");
    expect(sent).toEqual([]);
  });

  it("answers a 403 upload as permission_denied", async () => {
    const server = fakeHomeserver({
      uploadAnswer: () =>
        jsonResponse(403, { errcode: "M_FORBIDDEN", error: "Cannot upload this content" }),
    });
    const { adapter } = adapterWith(server);

    expect((await adapter.sendMessage(withFile(""))).error?.code).toBe("permission_denied");
  });

  it("answers an upload that got no answer as network_error, never throwing", async () => {
    const adapter = new MatrixAdapter({
      homeserverUrl: HOMESERVER,
      accessToken: TOKEN,
      userId: "@bot:example.org",
      __fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    adapter._installClient(fakeClient().client);

    const result = await adapter.sendMessage(withFile(""));

    expect(result.error?.code).toBe("network_error");
    expect(result.error?.message).not.toContain(TOKEN);
  });

  it("refuses a file before connect() with not_connected", async () => {
    const adapter = new MatrixAdapter({
      homeserverUrl: HOMESERVER,
      accessToken: TOKEN,
      userId: "@bot:example.org",
    });

    expect((await adapter.sendMessage(withFile(""))).error?.code).toBe("not_connected");
  });

  it("still refuses an edit that carries a file", async () => {
    const server = fakeHomeserver();
    const { adapter } = adapterWith(server);

    const result = await adapter.editMessage("$e1", withFile("edited"));

    expect(result.error?.code).toBe("attachments_unsupported");
    expect(server.requests).toEqual([]);
  });

  it("reports image and file attachments and the file limit in its capabilities", () => {
    const adapter = new MatrixAdapter({
      homeserverUrl: HOMESERVER,
      accessToken: TOKEN,
      userId: "@bot:example.org",
      maxFileBytes: 1234,
    });

    expect(adapter.capabilities.attachments).toEqual(["image", "file"]);
    expect(adapter.capabilities.files).toEqual({ maxBytes: 1234 });
    expect(
      new MatrixAdapter({ homeserverUrl: HOMESERVER, accessToken: TOKEN, userId: "@bot:x" })
        .capabilities.files,
    ).toEqual({ maxBytes: 50 * 1024 * 1024 });
  });

  it("rejects a maxFileBytes that is not a positive integer at construction", () => {
    expect(
      () =>
        new MatrixAdapter({
          homeserverUrl: HOMESERVER,
          accessToken: TOKEN,
          userId: "@bot:example.org",
          maxFileBytes: 0,
        }),
    ).toThrow(expect.objectContaining({ code: "max_file_bytes_invalid" }));
  });
});

describe("MatrixAdapter sending a file into an encrypted room", () => {
  it("uploads ciphertext without a file name and sends an EncryptedFile that decrypts to the plaintext", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server, { encrypted: true, encryption: true });

    const result = await adapter.sendMessage(withFile(""));

    expect(result.ok).toBe(true);
    const upload = server.requests[0] as Request;
    expect(upload.url).toBe(`${HOMESERVER}/_matrix/media/v3/upload`);
    expect(upload.headers["content-type"]).toBe("application/octet-stream");
    expect(upload.body).toHaveLength(PDF.length);
    expect(upload.body).not.toEqual(PDF);
    const content = sent[0]?.content as unknown as FileMessageContent;
    expect(content.url).toBeUndefined();
    expect(content.body).toBe("report.pdf");
    const file = content.file as EncryptedFile;
    expect(file).toMatchObject({
      url: "mxc://example.org/media1",
      v: "v2",
      key: { kty: "oct", alg: "A256CTR", ext: true, key_ops: ["encrypt", "decrypt"] },
    });
    expect(file.key.k).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(file.iv).toMatch(/^[A-Za-z0-9+/]{22}$/);
    expect(Buffer.from(file.iv, "base64").subarray(8)).toEqual(Buffer.alloc(8));
    expect(file.hashes.sha256).toMatch(/^[A-Za-z0-9+/]{43}$/);
    expect(await decryptAttachment(upload.body as Uint8Array, file)).toEqual(PDF);
  });

  it("uses a new key and IV for every file", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server, { encrypted: true, encryption: true });
    const out = withFile("");

    await adapter.sendMessage({
      ...out,
      attachments: [...(out.attachments ?? []), ...(out.attachments ?? [])],
    });

    const [first, second] = sent.map((event) => (event.content as { file: EncryptedFile }).file);
    expect(first?.key.k).not.toBe(second?.key.k);
    expect(first?.iv).not.toBe(second?.iv);
  });

  it("refuses with encrypted_room_unsupported and uploads nothing when the adapter does not encrypt", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server, { encrypted: true });

    const result = await adapter.sendMessage(withFile("secret"));

    expect(result.error?.code).toBe("encrypted_room_unsupported");
    expect(server.requests).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("encrypts when only the crypto API reports the room encrypted", async () => {
    const server = fakeHomeserver();
    const adapter = new MatrixAdapter({
      homeserverUrl: HOMESERVER,
      accessToken: TOKEN,
      userId: "@bot:example.org",
      __fetch: server.fetch,
      encryption: { storeDir: "/tmp/never-opened" },
    });
    const { client, sent } = fakeClient(false);
    adapter._installClient({
      ...client,
      getCrypto: () => ({ isEncryptionEnabledInRoom: async () => true }),
    });

    await adapter.sendMessage(withFile(""));

    expect(server.requests[0]?.headers["content-type"]).toBe("application/octet-stream");
    const content = sent[0]?.content as { file?: EncryptedFile };
    expect(content.file?.v).toBe("v2");
  });
});

function fileEvent(content: FileMessageContent): MatrixEventLike {
  return {
    getId: () => "$in1",
    getSender: () => "@alice:example.org",
    getRoomId: () => ROOM,
    getType: () => "m.room.message",
    getContent: () => content as ReturnType<MatrixEventLike["getContent"]>,
    getTs: () => Date.now(),
  };
}

const room: MatrixRoomLike = { roomId: ROOM, getJoinedMemberCount: () => 2 };

describe("an inbound m.file", () => {
  function sourceFor(server: ReturnType<typeof fakeHomeserver>, maxBytes = 1024) {
    return {
      endpoint: { homeserverUrl: HOMESERVER, accessToken: TOKEN, fetch: server.fetch },
      maxBytes,
    };
  }

  it("exposes the file, downloading it once from the authenticated media endpoint on read()", async () => {
    const server = fakeHomeserver();
    server.stored.set("abc", PDF);
    const event = matrixEventToMessageEvent(
      fileEvent({
        msgtype: "m.file",
        body: "report.pdf",
        url: "mxc://example.org/abc",
        info: { mimetype: "application/pdf", size: PDF.length },
      }),
      room,
      sourceFor(server),
    );

    const file = event?.files?.[0];
    expect(file).toMatchObject({
      filename: "report.pdf",
      mediaType: "application/pdf",
      size: PDF.length,
    });
    expect(event?.text).toBe("");
    expect(server.requests).toEqual([]);
    expect(await file?.read()).toEqual(PDF);
    expect(await file?.read()).toEqual(PDF);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.url).toBe(
      `${HOMESERVER}/_matrix/client/v1/media/download/example.org/abc`,
    );
    expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("keeps a caption that differs from the file name as the event text", () => {
    const event = matrixEventToMessageEvent(
      fileEvent({
        msgtype: "m.file",
        body: "the Q3 numbers",
        filename: "q3.csv",
        url: "mxc://example.org/x",
      }),
      room,
      sourceFor(fakeHomeserver()),
    );

    expect(event?.text).toBe("the Q3 numbers");
    expect(event?.files?.[0]?.filename).toBe("q3.csv");
  });

  it("rejects read() of a file whose declared size is over the bound without downloading", async () => {
    const server = fakeHomeserver();
    const event = matrixEventToMessageEvent(
      fileEvent({
        msgtype: "m.file",
        body: "big.bin",
        url: "mxc://example.org/abc",
        info: { size: 5000 },
      }),
      room,
      sourceFor(server, 100),
    );

    await expect(event?.files?.[0]?.read()).rejects.toBeInstanceOf(MediaReadError);
    expect(server.requests).toEqual([]);
  });

  it("rejects read() with a MediaReadError that does not carry the token when the homeserver refuses", async () => {
    const server = fakeHomeserver();
    const event = matrixEventToMessageEvent(
      fileEvent({ msgtype: "m.file", body: "gone.pdf", url: "mxc://example.org/missing" }),
      room,
      sourceFor(server),
    );

    const error = await event?.files?.[0]?.read().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MediaReadError);
    expect((error as Error).message).toContain("404");
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("decrypts an encrypted file after checking its hash", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server, { encrypted: true, encryption: true });
    await adapter.sendMessage(withFile(""));
    const outgoing = sent[0]?.content as unknown as FileMessageContent;

    const event = matrixEventToMessageEvent(fileEvent(outgoing), room, sourceFor(server));

    expect(await event?.files?.[0]?.read()).toEqual(PDF);
  });

  it("rejects an encrypted file whose ciphertext does not match its hash", async () => {
    const server = fakeHomeserver();
    const { adapter, sent } = adapterWith(server, { encrypted: true, encryption: true });
    await adapter.sendMessage(withFile(""));
    const outgoing = sent[0]?.content as unknown as FileMessageContent;
    const stored = server.stored.get("media1") as Uint8Array;
    stored[0] = (stored[0] as number) ^ 0xff;

    const event = matrixEventToMessageEvent(fileEvent(outgoing), room, sourceFor(server));

    const error = await event?.files?.[0]?.read().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(AttachmentDecryptionError);
    expect((error as Error).message).toContain("sha256");
  });

  it("exposes an inbound m.image as images", async () => {
    const server = fakeHomeserver();
    server.stored.set("img", new Uint8Array([1, 2, 3]));
    const event = matrixEventToMessageEvent(
      fileEvent({
        msgtype: "m.image" as "m.file",
        body: "photo.png",
        url: "mxc://example.org/img",
        info: { mimetype: "image/png" },
      }),
      room,
      sourceFor(server),
    );

    expect(event?.files).toBeUndefined();
    expect(event?.images?.[0]?.mediaType).toBe("image/png");
    expect(await event?.images?.[0]?.read()).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("reaches the handler with files through the adapter's sync path", async () => {
    const server = fakeHomeserver();
    server.stored.set("abc", PDF);
    const adapter = new MatrixAdapter({
      homeserverUrl: HOMESERVER,
      accessToken: TOKEN,
      userId: "@bot:example.org",
      __fetch: server.fetch,
    });
    const listeners: Array<(e: MatrixEventLike, r: MatrixRoomLike) => void> = [];
    const { client } = fakeClient();
    adapter._installClient({ ...client, on: (_e: "Room.timeline", l) => listeners.push(l) });
    const received: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      received.push(event);
    });

    listeners[0]?.(
      fileEvent({ msgtype: "m.file", body: "report.pdf", url: "mxc://example.org/abc" }),
      room,
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(await received[0]?.files?.[0]?.read()).toEqual(PDF);
  });
});
