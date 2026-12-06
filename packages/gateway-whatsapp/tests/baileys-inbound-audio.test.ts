/**
 * A Baileys voice note or audio file as `event.audio` (row H-2).
 *
 * The envelope's `audioMessage` carries the fields of WAProto's `Message.IAudioMessage` as
 * Baileys 7.0.0-rc14 declares them (`WAProto/index.d.ts`: `url`, `mimetype`, `fileSha256`,
 * `fileLength`, `seconds`, `ptt`, `mediaKey`, `fileEncSha256`, `directPath`,
 * `mediaKeyTimestamp`). The download is Baileys' `downloadMediaMessage` in stream form,
 * standing behind `BaileysSocketLike.downloadMedia`; here a fake socket answers it, and a stub
 * module stands in for the library where `createBaileysSocket` wires it.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { InboundAudioReadError } from "loopzero-gateway";
import { afterEach, describe, expect, it } from "vitest";

import { WhatsAppBaileysBackend } from "../src/backend/baileys/index.js";
import { normalizeBaileysMessage } from "../src/backend/baileys/normalize.js";
import {
  type BaileysEventMap,
  type BaileysSocketLike,
  createBaileysSocket,
} from "../src/backend/baileys/socket.js";
import type { WhatsAppInboundEvent } from "../src/backend-types.js";

const OPUS = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 7, 7, 7]);

/** WAProto `Message.IAudioMessage`, the fields a received voice note carries. */
interface AudioMessageFields {
  readonly url?: string;
  readonly mimetype?: string;
  readonly fileSha256?: Uint8Array;
  readonly fileLength?: number | string | { toNumber(): number };
  readonly seconds?: number;
  readonly ptt?: boolean;
  readonly mediaKey?: Uint8Array;
  readonly fileEncSha256?: Uint8Array;
  readonly directPath?: string;
  readonly mediaKeyTimestamp?: number;
}

const VOICE_NOTE: AudioMessageFields = {
  url: "https://mmg.whatsapp.net/v/t62.7117-24/voice.enc",
  mimetype: "audio/ogg; codecs=opus",
  fileSha256: new Uint8Array(32),
  fileLength: OPUS.length,
  seconds: 4,
  ptt: true,
  mediaKey: new Uint8Array(32),
  fileEncSha256: new Uint8Array(32),
  directPath: "/v/t62.7117-24/voice.enc",
  mediaKeyTimestamp: 1_700_000_000,
};

function envelope(message: Record<string, unknown>, id = "A1"): unknown {
  return {
    key: { remoteJid: "5511999999999@s.whatsapp.net", fromMe: false, id },
    messageTimestamp: 1_700_000_000,
    pushName: "Ana",
    message,
  };
}

/** A socket that serves `answer` for every media download and records each call. */
class DownloadingSocket implements BaileysSocketLike {
  readonly downloads: unknown[] = [];
  private listeners: { [K in keyof BaileysEventMap]?: Array<(p: BaileysEventMap[K]) => void> } = {};
  constructor(private readonly answer: () => Promise<ReadableStream<Uint8Array>>) {}
  readonly ev = {
    on: <K extends keyof BaileysEventMap>(event: K, listener: (p: BaileysEventMap[K]) => void) => {
      const existing = this.listeners[event] ?? [];
      existing.push(listener as never);
      this.listeners[event] = existing;
    },
  };
  async sendMessage(): Promise<{ key?: { id?: string } }> {
    return { key: { id: "out" } };
  }
  async downloadMedia(message: unknown): Promise<ReadableStream<Uint8Array>> {
    this.downloads.push(message);
    return this.answer();
  }
  emit<K extends keyof BaileysEventMap>(event: K, payload: BaileysEventMap[K]): void {
    for (const listener of this.listeners[event] ?? []) listener(payload as never);
  }
}

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new Response(bytes as Uint8Array<ArrayBuffer>).body as ReadableStream<Uint8Array>;
}

async function connectedBackend(socket: DownloadingSocket) {
  const backend = new WhatsAppBaileysBackend({
    sessionDir: "/tmp/does-not-matter",
    connectTimeoutMs: 500,
    socketFactory: async () => socket,
  });
  const connecting = backend.connect();
  await new Promise((resolve) => setImmediate(resolve));
  socket.emit("connection.update", { connection: "open" });
  expect(await connecting).toBe(true);
  const events: WhatsAppInboundEvent[] = [];
  backend.onInbound(async (event) => void events.push(event));
  return { backend, events };
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("a Baileys audioMessage", () => {
  it("reaches the handler with empty text and event.audio described by the message", async () => {
    const socket = new DownloadingSocket(async () => streamOf(OPUS));
    const { backend, events } = await connectedBackend(socket);

    socket.emit("messages.upsert", {
      messages: [envelope({ audioMessage: VOICE_NOTE })],
      type: "notify",
    });
    await until(() => events.length === 1, "the audio event");

    expect(events[0]?.text).toBe("");
    expect(events[0]?.audio).toMatchObject({
      mediaType: "audio/ogg; codecs=opus",
      durationSeconds: 4,
      size: OPUS.length,
    });
    expect(socket.downloads).toEqual([]);
    await backend.disconnect();
  });

  it("downloads once, through the socket, with the whole envelope", async () => {
    const socket = new DownloadingSocket(async () => streamOf(OPUS));
    const { backend, events } = await connectedBackend(socket);
    const raw = envelope({ audioMessage: VOICE_NOTE });
    socket.emit("messages.upsert", { messages: [raw], type: "notify" });
    await until(() => events.length === 1, "the audio event");

    expect(await events[0]?.audio?.read()).toEqual(OPUS);
    expect(await events[0]?.audio?.read()).toEqual(OPUS);

    expect(socket.downloads).toEqual([raw]);
    await backend.disconnect();
  });

  it("finds the audio inside an ephemeral wrapper", () => {
    const event = normalizeBaileysMessage(
      envelope({ ephemeralMessage: { message: { audioMessage: VOICE_NOTE } } }),
      {
        readAudio: (_raw, audio) => ({
          read: async () => OPUS,
          mediaType: audio.mimetype ?? "",
          durationSeconds: audio.seconds ?? 0,
        }),
      },
    );

    expect(event?.audio?.durationSeconds).toBe(4);
  });

  it("reads a fileLength that arrives as a protobuf Long", () => {
    let seenLength: number | undefined;
    normalizeBaileysMessage(
      envelope({ audioMessage: { ...VOICE_NOTE, fileLength: { toNumber: () => 1234 } } }),
      {
        readAudio: (_raw, audio) => {
          seenLength = audio.fileLength;
          return { read: async () => OPUS, mediaType: "audio/ogg", durationSeconds: 0 };
        },
      },
    );

    expect(seenLength).toBe(1234);
  });

  it("refuses an audio message, as before, when nothing can read it", () => {
    expect(normalizeBaileysMessage(envelope({ audioMessage: VOICE_NOTE }))).toBeUndefined();
  });

  it("rejects too_large without downloading when fileLength passes 20 MiB", async () => {
    const socket = new DownloadingSocket(async () => streamOf(OPUS));
    const { backend, events } = await connectedBackend(socket);
    socket.emit("messages.upsert", {
      messages: [envelope({ audioMessage: { ...VOICE_NOTE, fileLength: 20 * 1024 * 1024 + 1 } })],
      type: "notify",
    });
    await until(() => events.length === 1, "the audio event");

    const error = await events[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
    expect(socket.downloads).toEqual([]);
    await backend.disconnect();
  });

  it("rejects download_failed, without Baileys' error text, when the download throws", async () => {
    const socket = new DownloadingSocket(async () => {
      throw new Error("Failed to fetch stream from https://mmg.whatsapp.net/secret-path");
    });
    const { backend, events } = await connectedBackend(socket);
    socket.emit("messages.upsert", {
      messages: [envelope({ audioMessage: VOICE_NOTE })],
      type: "notify",
    });
    await until(() => events.length === 1, "the audio event");

    const error = await events[0]?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("download_failed");
    expect((error as Error).message).not.toContain("secret-path");
    await backend.disconnect();
  });

  it("rejects disconnected for a read after the backend disconnected", async () => {
    const socket = new DownloadingSocket(async () => streamOf(OPUS));
    const { backend, events } = await connectedBackend(socket);
    socket.emit("messages.upsert", {
      messages: [envelope({ audioMessage: VOICE_NOTE })],
      type: "notify",
    });
    await until(() => events.length === 1, "the audio event");
    await backend.disconnect();

    const error = await events[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("disconnected");
  });
});

let stubDir: string | undefined;

afterEach(() => {
  if (stubDir !== undefined) rmSync(stubDir, { recursive: true, force: true });
  stubDir = undefined;
});

describe("createBaileysSocket wiring the media download", () => {
  function stubModule(withDownload: boolean): string {
    stubDir = mkdtempSync(join(tmpdir(), "baileys-audio-stub-"));
    const file = join(stubDir, "stub.mjs");
    writeFileSync(
      file,
      `
import { Readable } from "node:stream";
export function makeWASocket() {
  return { ev: { on() {} }, sendMessage: async () => ({ key: { id: "x" } }) };
}
export async function useMultiFileAuthState() {
  return { state: {}, saveCreds: async () => {} };
}
${
  withDownload
    ? `export async function downloadMediaMessage(message, type, options) {
  globalThis.__downloadCall = { message, type, hasSignal: options?.options?.signal instanceof AbortSignal };
  return Readable.from([Buffer.from([1, 2, 3])]);
}`
    : ""
}
`,
    );
    return pathToFileURL(file).href;
  }

  it("adds downloadMedia that streams downloadMediaMessage's output, passing the abort signal", async () => {
    const socket = await createBaileysSocket({
      sessionDir: "/tmp/x",
      specifier: stubModule(true),
      onQr: () => {},
    });
    const raw = { key: { id: "m" } };

    const stream = await socket.downloadMedia?.(raw, new AbortController().signal);
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());

    expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect((globalThis as { __downloadCall?: unknown }).__downloadCall).toEqual({
      message: raw,
      type: "stream",
      hasSignal: true,
    });
  });

  it("leaves downloadMedia out when the module has no downloadMediaMessage", async () => {
    const socket = await createBaileysSocket({
      sessionDir: "/tmp/x",
      specifier: stubModule(false),
      onQr: () => {},
    });

    expect(socket.downloadMedia).toBeUndefined();
  });
});
