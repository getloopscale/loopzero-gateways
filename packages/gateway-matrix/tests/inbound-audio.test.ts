/**
 * An inbound `m.audio` as `event.audio` (row H-2).
 *
 * The content is shaped after the Client-Server API v1.19, "m.audio"
 * (https://spec.matrix.org/v1.19/client-server-api/#maudio, read 2026-12-02): `body`, an optional
 * `filename`, `url` or `file`, and an AudioInfo `info` whose `duration` is in milliseconds. The
 * voice flag is MSC3245's `org.matrix.msc3245.voice`, which Element sets on a voice message.
 * The homeserver is answered in-process.
 */

import type { MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { MatrixAdapter } from "../src/adapter.js";
import type { MatrixSdkClient } from "../src/client.js";
import { MediaReadError } from "../src/media.js";
import { matrixEventToMessageEvent } from "../src/normalize.js";
import type { MediaReadSource } from "../src/read-files.js";
import type { MatrixEventLike, MatrixRoomLike } from "../src/types.js";

/** Spec: the content of an `m.audio` room message, with the MSC3245 voice marker. */
interface AudioMessageContent {
  readonly msgtype: "m.audio";
  readonly body: string;
  readonly filename?: string;
  readonly url?: string;
  readonly info?: {
    readonly mimetype?: string;
    readonly size?: number;
    readonly duration?: number;
  };
  readonly "org.matrix.msc3245.voice"?: Record<string, never>;
}

const HOMESERVER = "https://hs.example.org";
const TOKEN = "syt_audio_token";
const ROOM = "!room:example.org";
const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]);

function fakeHomeserver(stored: Record<string, Uint8Array>) {
  const requests: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    requests.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
    const mediaId = /\/media\/download\/example\.org\/([A-Za-z0-9_-]+)$/.exec(url)?.[1];
    const bytes = mediaId === undefined ? undefined : stored[mediaId];
    if (bytes === undefined) {
      return new Response(JSON.stringify({ errcode: "M_NOT_FOUND" }), { status: 404 });
    }
    return new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200 });
  };
  return { fetch, requests };
}

function audioEvent(content: AudioMessageContent): MatrixEventLike {
  return {
    getId: () => "$voice1",
    getSender: () => "@alice:example.org",
    getRoomId: () => ROOM,
    getType: () => "m.room.message",
    getContent: () => content as ReturnType<MatrixEventLike["getContent"]>,
    getTs: () => Date.now(),
  };
}

const room: MatrixRoomLike = { roomId: ROOM, getJoinedMemberCount: () => 2 };

function sourceFor(server: ReturnType<typeof fakeHomeserver>, maxBytes = 1024): MediaReadSource {
  return {
    endpoint: { homeserverUrl: HOMESERVER, accessToken: TOKEN, fetch: server.fetch },
    maxBytes,
  };
}

const VOICE: AudioMessageContent = {
  msgtype: "m.audio",
  body: "Voice message.ogg",
  url: "mxc://example.org/voice1",
  info: { mimetype: "audio/ogg", size: OGG.length, duration: 4_600 },
  "org.matrix.msc3245.voice": {},
};

describe("an inbound m.audio", () => {
  it("carries a voice message as event.audio, read once from the authenticated media endpoint", async () => {
    const server = fakeHomeserver({ voice1: OGG });
    const event = matrixEventToMessageEvent(audioEvent(VOICE), room, sourceFor(server));

    expect(event?.audio).toMatchObject({
      mediaType: "audio/ogg",
      durationSeconds: 5,
      size: OGG.length,
    });
    expect(event?.files).toBeUndefined();
    expect(event?.text).toBe("");
    expect(server.requests).toEqual([]);
    expect(await event?.audio?.read()).toEqual(OGG);
    expect(await event?.audio?.read()).toEqual(OGG);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.url).toBe(
      `${HOMESERVER}/_matrix/client/v1/media/download/example.org/voice1`,
    );
    expect(server.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("labels an audio file with no mimetype audio/ogg and reports 0 seconds with no duration", () => {
    const event = matrixEventToMessageEvent(
      audioEvent({ msgtype: "m.audio", body: "memo", url: "mxc://example.org/a" }),
      room,
      sourceFor(fakeHomeserver({})),
    );

    expect(event?.audio?.mediaType).toBe("audio/ogg");
    expect(event?.audio?.durationSeconds).toBe(0);
  });

  it("rejects read() of audio declared larger than the bound without downloading", async () => {
    const server = fakeHomeserver({ voice1: OGG });
    const event = matrixEventToMessageEvent(
      audioEvent({ ...VOICE, info: { mimetype: "audio/ogg", size: 5_000 } }),
      room,
      sourceFor(server, 100),
    );

    await expect(event?.audio?.read()).rejects.toBeInstanceOf(MediaReadError);
    expect(server.requests).toEqual([]);
  });

  it("caps audio at 20 MiB even when the adapter's file limit is higher", async () => {
    const server = fakeHomeserver({ voice1: OGG });
    const event = matrixEventToMessageEvent(
      audioEvent({ ...VOICE, info: { mimetype: "audio/ogg", size: 20 * 1024 * 1024 + 1 } }),
      room,
      sourceFor(server, 50 * 1024 * 1024),
    );

    await expect(event?.audio?.read()).rejects.toBeInstanceOf(MediaReadError);
    expect(server.requests).toEqual([]);
  });

  it("rejects read() with a MediaReadError that does not carry the token when the homeserver refuses", async () => {
    const server = fakeHomeserver({});
    const event = matrixEventToMessageEvent(audioEvent(VOICE), room, sourceFor(server));

    const error = await event?.audio?.read().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MediaReadError);
    expect((error as Error).message).toContain("404");
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("carries no audio for an m.audio that names neither url nor file", () => {
    const event = matrixEventToMessageEvent(
      audioEvent({ msgtype: "m.audio", body: "nothing" }),
      room,
      sourceFor(fakeHomeserver({})),
    );

    expect(event?.audio).toBeUndefined();
  });

  it("reaches the handler with event.audio through the adapter's sync path", async () => {
    const server = fakeHomeserver({ voice1: OGG });
    const adapter = new MatrixAdapter({
      homeserverUrl: HOMESERVER,
      accessToken: TOKEN,
      userId: "@bot:example.org",
      __fetch: server.fetch,
    });
    const listeners: Array<(e: MatrixEventLike, r: MatrixRoomLike) => void> = [];
    const client = {
      on: (_event: "Room.timeline", listener: (e: MatrixEventLike, r: MatrixRoomLike) => void) => {
        listeners.push(listener);
      },
      off() {},
      async whoami() {
        return { user_id: "@bot:example.org", device_id: "DEV" };
      },
      async startClient() {},
      stopClient() {},
      async sendTextMessage() {
        return { event_id: "$out" };
      },
      async getRoomIdForAlias(alias: string) {
        return { room_id: alias };
      },
      getRoom() {
        return null;
      },
      getUserId() {
        return "@bot:example.org";
      },
    } satisfies MatrixSdkClient;
    adapter._installClient(client);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      received.push(event);
    });

    listeners[0]?.(audioEvent(VOICE), room);
    await new Promise((resolve) => setImmediate(resolve));

    expect(received[0]?.audio?.durationSeconds).toBe(5);
    expect(await received[0]?.audio?.read()).toEqual(OGG);
  });
});
