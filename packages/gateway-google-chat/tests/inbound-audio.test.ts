/**
 * An inbound Google Chat audio attachment as `event.audio` (row H-2).
 *
 * The attachment is shaped from the Attachment resource's JSON representation
 * (https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages.attachments,
 * read 2026-12-03): `name`, `contentName`, `contentType`, `source` and
 * `attachmentDataRef.resourceName`, carried in the Message's `attachment` list
 * (https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages, read
 * 2026-12-03). Google publishes no example payload with an attachment; the values are made up in
 * that shape. The bytes come from `media.download`, `GET /v1/media/{resourceName}?alt=media`
 * (https://developers.google.com/workspace/chat/api/reference/rest/v1/media/download, read
 * 2026-12-03). Google is answered in-process.
 */

import { createServer } from "node:net";

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { afterEach, describe, expect, it } from "vitest";

import { GoogleChatAdapter } from "../src/index.js";
import { chatEventToMessageEvent } from "../src/normalize.js";
import {
  APP_PRIVATE_KEY_PEM,
  AUDIENCE,
  idToken,
  messageEvent,
  NOW_MS,
  SERVICE_ACCOUNT,
  scriptedGoogle,
} from "./fixtures.js";

const RESOURCE = "spaces/AAA/attachments/ATT1";
const MEDIA_URL = `https://chat.googleapis.com/v1/media/${RESOURCE}?alt=media`;
const M4A = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);

/** An uploaded attachment, in the shape of the Attachment resource. */
function attachment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "spaces/AAA/messages/M1/attachments/ATT1",
    contentName: "voice-note.m4a",
    contentType: "audio/mp4",
    source: "UPLOADED_CONTENT",
    attachmentDataRef: { resourceName: RESOURCE },
    ...overrides,
  };
}

/** A direct-message MESSAGE event whose message carries `attachments` and no text. */
function audioMessageEvent(attachments: unknown[] = [attachment()]): Record<string, unknown> {
  return messageEvent({
    space: { name: "spaces/AAA", type: "DM", spaceType: "DIRECT_MESSAGE" },
    message: { name: "spaces/AAA/messages/M1", attachment: attachments },
  });
}

/** Scripted Google that also serves the media endpoint, with `media` as its answer. */
function googleWithMedia(
  media: () => Response = () => new Response(M4A as Uint8Array<ArrayBuffer>),
) {
  const google = scriptedGoogle();
  const downloads: Array<{ url: string; authorization: string | null }> = [];
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if (input.startsWith("https://chat.googleapis.com/v1/media/")) {
      downloads.push({
        url: input,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      return media();
    }
    return google.fetch(input, init);
  };
  return { google, downloads, fetch };
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        resolve(typeof address === "object" && address !== null ? address.port : 0),
      );
    });
  });
}

const open: GoogleChatAdapter[] = [];
afterEach(async () => {
  for (const adapter of open.splice(0)) await adapter.disconnect();
});

/** A connected adapter in external mode, and the events one request delivered to it. */
async function deliver(
  body: Record<string, unknown>,
  fetch: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<MessageEvent[]> {
  const adapter = new GoogleChatAdapter({
    serviceAccountEmail: SERVICE_ACCOUNT,
    privateKey: APP_PRIVATE_KEY_PEM,
    audience: AUDIENCE,
    port: await freePort(),
    fetch,
    now: () => NOW_MS,
  });
  open.push(adapter);
  expect(await adapter.connect()).toBe(true);
  const events: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    events.push(event);
  });
  await adapter.handleRequest(`Bearer ${idToken()}`, JSON.stringify(body));
  await new Promise((resolve) => setImmediate(resolve));
  return events;
}

describe("an inbound Google Chat audio attachment", () => {
  it("reaches the handler with empty text and event.audio, read from media.download with the app token", async () => {
    const { downloads, fetch } = googleWithMedia();

    const events = await deliver(audioMessageEvent(), fetch);

    expect(events).toHaveLength(1);
    expect(events[0]?.text).toBe("");
    expect(events[0]?.audio).toMatchObject({ mediaType: "audio/mp4", durationSeconds: 0 });
    expect(downloads).toEqual([]);
    expect(await events[0]?.audio?.read()).toEqual(M4A);
    expect(await events[0]?.audio?.read()).toEqual(M4A);
    expect(downloads).toEqual([{ url: MEDIA_URL, authorization: "Bearer token-1" }]);
  });

  it("rejects with InboundAudioReadError naming the status when Chat refuses the download", async () => {
    const { fetch } = googleWithMedia(() => new Response("{}", { status: 403 }));
    const [event] = await deliver(audioMessageEvent(), fetch);

    const error = await event?.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("download_status_403");
    expect((error as Error).message).not.toContain("token-1");
  });

  it("rejects audio whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { fetch } = googleWithMedia(() => new Response(big as Uint8Array<ArrayBuffer>));
    const [event] = await deliver(audioMessageEvent(), fetch);

    const error = await event?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("names access_token_failed and downloads nothing when the token exchange fails", async () => {
    let tokenFails = false;
    const { downloads, google, fetch } = googleWithMedia();
    const failingFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      if (tokenFails && input === "https://oauth2.googleapis.com/token") {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      return fetch(input, init);
    };
    google.tokenLifetimeS = 1;
    const [event] = await deliver(audioMessageEvent(), failingFetch);
    tokenFails = true;

    const error = await event?.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("access_token_failed");
    expect(downloads).toEqual([]);
  });
});

describe("chatEventToMessageEvent with attachments", () => {
  const request = async (): Promise<Response> => new Response(M4A as Uint8Array<ArrayBuffer>);

  it("leaves a text message with a non-audio attachment unchanged, with no audio", () => {
    const body = messageEvent({
      message: {
        name: "spaces/AAA/messages/M1",
        text: "@LoopZero hello there",
        argumentText: " hello there",
        attachment: [attachment({ contentType: "image/png", contentName: "a.png" })],
      },
    });

    const event = chatEventToMessageEvent(body, NOW_MS, request);

    expect(event?.text).toBe("hello there");
    expect(event?.audio).toBeUndefined();
  });

  it("skips an audio file that lives in Drive, which media.download does not serve", () => {
    const body = audioMessageEvent([
      attachment({
        source: "DRIVE_FILE",
        attachmentDataRef: undefined,
        driveDataRef: { driveFileId: "f1" },
      }),
    ]);

    expect(chatEventToMessageEvent(body, NOW_MS, request)).toBeUndefined();
  });

  it("drops an audio-only message when no media request is given", () => {
    expect(chatEventToMessageEvent(audioMessageEvent(), NOW_MS)).toBeUndefined();
  });
});
