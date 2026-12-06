/**
 * A WhatsApp Web voice note or audio file as `event.audio` (row H-2).
 *
 * The message fields follow the whatsapp-web.js reference (https://docs.wwebjs.dev/Message.html,
 * read 2026-12-03): `type` is a `MessageTypes` value, `'ptt'` for a voice note and `'audio'` for
 * an audio file (`VOICE: 'ptt'`, `AUDIO: 'audio'` in `src/util/Constants.js` of whatsapp-web.js
 * 1.34.7, which the global docs page names without values), `hasMedia` says media can be
 * downloaded, `duration` is the length in seconds as a string, and `downloadMedia()` answers a
 * `MessageMedia` (https://docs.wwebjs.dev/MessageMedia.html, read 2026-12-03): `mimetype`, `data`
 * in base64, `filename` and `filesize`, or undefined. `getMessageById` is the Client lookup
 * (https://docs.wwebjs.dev/Client.html). The raw `_data.mimetype` and `_data.size` are the values
 * `downloadMedia()` copies into `mimetype` and `filesize` in 1.34.7's `src/structures/Message.js`.
 *
 * The backend is driven over a fake child process; the bridge script itself runs against a stub
 * module in place of whatsapp-web.js.
 */

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable, Writable } from "node:stream";

import { InboundAudioReadError } from "loopzero-gateway";
import { afterEach, describe, expect, it } from "vitest";

import { WhatsAppWebBackend } from "../src/backend/web/index.js";
import type { BridgeHandle } from "../src/backend/web/lifecycle.js";
import type { WhatsAppInboundEvent } from "../src/backend-types.js";

const OPUS = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 9, 9, 9]);
const OPUS_BASE64 = Buffer.from(OPUS).toString("base64");

class FakeChild extends EventEmitter {
  pid = 4242;
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly written: string[] = [];
  readonly stdin: Writable;
  readonly stdout = new Readable({ read() {} });
  readonly stderr = new Readable({ read() {} });

  constructor() {
    super();
    const written = this.written;
    this.stdin = new Writable({
      write(chunk: Buffer | string, _enc, cb) {
        written.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
        cb();
      },
    });
  }

  kill(): boolean {
    this.killed = true;
    this.exitCode = 0;
    process.nextTick(() => this.emit("exit", 0, "SIGTERM"));
    return true;
  }

  commands(): Array<Record<string, unknown>> {
    return this.written.map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

/** A connected backend over a fake bridge, and the events its handler received. */
async function connectedBackend() {
  const child = new FakeChild();
  const handle: BridgeHandle = {
    child: child as unknown as BridgeHandle["child"],
    pidFilePath: "/tmp/fake-web-audio.pid",
  };
  const backend = new WhatsAppWebBackend({
    sessionId: "audio",
    spawnFactory: () => handle,
    connectTimeoutMs: 500,
  });
  const received: WhatsAppInboundEvent[] = [];
  backend.onInbound(async (event) => {
    received.push(event);
  });
  const connecting = backend.connect();
  await tick();
  child.stdout.push('{"event":"ready","botPhone":"5511999999999"}\n');
  await connecting;
  const feed = (event: unknown) => child.stdout.push(`${JSON.stringify(event)}\n`);
  return { backend, child, received, feed };
}

/** The `message` event the bridge writes for a voice note. */
function voiceNoteMessage(audio: Record<string, unknown> = {}) {
  return {
    event: "message",
    msgId: "false_5511888888888@c.us_3EB0VOICE",
    from: "5511888888888@c.us",
    body: "",
    isGroup: false,
    chatId: "5511888888888@c.us",
    contactName: "Ana",
    timestamp: 1_700_000_000_000,
    audio: { mimetype: "audio/ogg; codecs=opus", size: 7, seconds: 4, voice: true, ...audio },
  };
}

/** Answer the last `download_media` command the fake bridge received. */
function answerLastDownload(
  child: FakeChild,
  feed: (event: unknown) => void,
  answer: Record<string, unknown>,
) {
  const command = child.commands().findLast((c) => c.cmd === "download_media");
  feed({ event: "media", requestId: command?.requestId, ...answer });
}

describe("a WhatsApp Web voice note", () => {
  it("carries event.audio with the media type, size and duration, and downloads nothing yet", async () => {
    const { backend, child, received, feed } = await connectedBackend();

    feed(voiceNoteMessage());
    await tick();

    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("");
    expect(received[0]?.audio).toMatchObject({
      mediaType: "audio/ogg; codecs=opus",
      size: 7,
      durationSeconds: 4,
    });
    expect(child.commands().filter((c) => c.cmd === "download_media")).toEqual([]);
    await backend.disconnect();
  });

  it("reads the bytes once through one download_media command", async () => {
    const { backend, child, received, feed } = await connectedBackend();
    feed(voiceNoteMessage());
    await tick();

    const reading = received[0]?.audio?.read();
    await tick();
    answerLastDownload(child, feed, { ok: true, data: OPUS_BASE64 });

    expect(await reading).toEqual(OPUS);
    expect(await received[0]?.audio?.read()).toEqual(OPUS);
    const downloads = child.commands().filter((c) => c.cmd === "download_media");
    expect(downloads).toHaveLength(1);
    expect(downloads[0]).toMatchObject({
      wamid: "false_5511888888888@c.us_3EB0VOICE",
      maxBytes: 20 * 1024 * 1024,
    });
    await backend.disconnect();
  });

  it("rejects with InboundAudioReadError naming the bridge's code when the download fails", async () => {
    const { backend, child, received, feed } = await connectedBackend();
    feed(voiceNoteMessage());
    await tick();

    const reading = received[0]?.audio?.read().catch((err: unknown) => err);
    await tick();
    answerLastDownload(child, feed, { ok: false, code: "media_unavailable" });
    const error = await reading;

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("media_unavailable");
    await backend.disconnect();
  });

  it("rejects audio whose reported size passes 20 MiB with too_large, sending no command", async () => {
    const { backend, child, received, feed } = await connectedBackend();
    feed(voiceNoteMessage({ size: 20 * 1024 * 1024 + 1 }));
    await tick();

    const error = await received[0]?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
    expect(child.commands().filter((c) => c.cmd === "download_media")).toEqual([]);
    await backend.disconnect();
  });

  it("rejects with disconnected when the bridge goes away before answering", async () => {
    const { backend, received, feed } = await connectedBackend();
    feed(voiceNoteMessage());
    await tick();

    const reading = received[0]?.audio?.read().catch((err: unknown) => err);
    await tick();
    await backend.disconnect();

    expect(((await reading) as InboundAudioReadError).reason).toBe("disconnected");
  });

  it("names the voice note media type by default when the message reports none", async () => {
    const { backend, received, feed } = await connectedBackend();
    feed(voiceNoteMessage({ mimetype: undefined }));
    await tick();

    expect(received[0]?.audio?.mediaType).toBe("audio/ogg; codecs=opus");
    await backend.disconnect();
  });

  it("leaves a text message without audio", async () => {
    const { backend, received, feed } = await connectedBackend();
    const { audio: _audio, ...text } = voiceNoteMessage();
    feed({ ...text, msgId: "false_5511888888888@c.us_3EB0TEXT", body: "hello" });
    await tick();

    expect(received[0]?.text).toBe("hello");
    expect(received[0]?.audio).toBeUndefined();
    await backend.disconnect();
  });
});

const BRIDGE = join(import.meta.dirname, "..", "src", "bridge", "whatsapp-web-bridge.mjs");
let scratch: string | undefined;

afterEach(() => {
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

/**
 * A stand-in for whatsapp-web.js: a `Client` that, once initialised, reports ready and receives
 * one voice note, one audio file and one text message shaped like the reference's `Message`.
 * `downloadMedia()` answers per message id: the bytes, undefined, or a throw.
 */
function stubModule(dir: string): string {
  const path = join(dir, "wwebjs-stub.mjs");
  writeFileSync(
    path,
    `
const handlers = {};
function message(id, type, extra) {
  return {
    id: { _serialized: id },
    from: "5511888888888@c.us",
    body: "",
    type,
    hasMedia: type !== "chat",
    timestamp: 1700000000,
    _data: { notifyName: "Ana" },
    ...extra,
  };
}
const messages = {
  voice: message("voice", "ptt", {
    duration: "4",
    _data: { notifyName: "Ana", mimetype: "audio/ogg; codecs=opus", size: 7 },
    downloadMedia: async () => ({ mimetype: "audio/ogg; codecs=opus", data: "${OPUS_BASE64}", filename: null, filesize: 7 }),
  }),
  file: message("file", "audio", {
    duration: "61",
    _data: { notifyName: "Ana", mimetype: "audio/mpeg", size: 7 },
    downloadMedia: async () => undefined,
  }),
  broken: message("broken", "ptt", {
    downloadMedia: async () => { throw new Error("evaluation failed"); },
  }),
  text: message("text", "chat", { body: "hello" }),
};
export class Client {
  constructor() { this.info = { wid: { user: "5511999999999" } }; }
  on(name, handler) { handlers[name] = handler; }
  async initialize() {
    handlers.ready?.();
    handlers.message?.(messages.voice);
    handlers.message?.(messages.file);
    handlers.message?.(messages.text);
  }
  async getMessageById(id) { return messages[id] ?? null; }
  async destroy() {}
}
export class LocalAuth {}
export default { Client, LocalAuth };
`,
  );
  return path;
}

describe("the web bridge script", () => {
  it("reports audio fields on a voice note and serves its media on download_media", async () => {
    scratch = mkdtempSync(join(tmpdir(), "wa-audio-bridge-"));
    const child = spawn(
      process.execPath,
      [BRIDGE, "--session", "audio", "--specifier", stubModule(scratch)],
      { cwd: scratch, stdio: ["pipe", "pipe", "pipe"] },
    );
    const events: Array<Record<string, unknown>> = [];
    const waiters: Array<() => void> = [];
    createInterface({ input: child.stdout }).on("line", (line) => {
      events.push(JSON.parse(line) as Record<string, unknown>);
      for (const wake of waiters.splice(0)) wake();
    });
    const eventMatching = async (match: (e: Record<string, unknown>) => boolean) => {
      for (;;) {
        const found = events.find(match);
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    };
    const download = (requestId: string, wamid: string, maxBytes = 20 * 1024 * 1024) => {
      child.stdin.write(
        `${JSON.stringify({ cmd: "download_media", requestId, wamid, maxBytes })}\n`,
      );
      return eventMatching((e) => e.event === "media" && e.requestId === requestId);
    };

    try {
      const voice = await eventMatching((e) => e.event === "message" && e.msgId === "voice");
      const file = await eventMatching((e) => e.event === "message" && e.msgId === "file");
      const text = await eventMatching((e) => e.event === "message" && e.msgId === "text");

      expect(voice.audio).toEqual({
        mimetype: "audio/ogg; codecs=opus",
        size: 7,
        seconds: 4,
        voice: true,
      });
      expect(file.audio).toEqual({ mimetype: "audio/mpeg", size: 7, seconds: 61, voice: false });
      expect(text.audio).toBeUndefined();

      expect(await download("r1", "voice")).toEqual({
        event: "media",
        requestId: "r1",
        ok: true,
        data: OPUS_BASE64,
      });
      expect(await download("r2", "voice", 6)).toMatchObject({ ok: false, code: "too_large" });
      expect(await download("r3", "file")).toMatchObject({ ok: false, code: "media_unavailable" });
      expect(await download("r4", "broken")).toMatchObject({ ok: false, code: "download_failed" });
      expect(await download("r5", "gone")).toMatchObject({ ok: false, code: "message_not_found" });
    } finally {
      child.stdin.write(`${JSON.stringify({ cmd: "shutdown" })}\n`);
      await new Promise((resolve) => child.once("close", resolve));
    }
  }, 20_000);
});
