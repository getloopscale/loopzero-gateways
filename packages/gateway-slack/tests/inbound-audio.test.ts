/**
 * Audio on Slack (row H-2): the first `audio/*` file of a `file_share` message becomes
 * `event.audio`, read on demand from `url_private_download` with the bot token, which is sent only
 * to files.slack.com.
 *
 * The file objects are hand-built and typed by the published interfaces: the message event's
 * `File` from `@slack/types` (through `@slack/bolt`) for the fields every file has, and
 * `duration_ms` from `@slack/web-api`'s file type, which Slack documents for audio and video
 * (https://docs.slack.dev/reference/objects/file-object, read 2026-12-01). No Slack workspace was
 * available to record a real audio upload or a recorded clip, so the exact `mimetype` Slack gives
 * a clip recorded in its client is not verified here.
 *
 * `@slack/bolt` is mocked at module level, as the other suites do; the download goes through the
 * adapter's `fetch` option, so nothing reaches Slack.
 */

import type { types, webApi } from "@slack/bolt";
import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { beforeEach, describe, expect, it, vi } from "vitest";

const eventMock = vi.fn();

vi.mock("@slack/bolt", () => {
  class MockApp {
    public client = { auth: { test: async () => ({ user_id: "UBOT1234" }) } };
    event = eventMock;
    start = async () => undefined;
    stop = async () => undefined;
  }
  return { default: { App: MockApp }, App: MockApp };
});

import { SlackAdapter } from "../src/adapter.js";

type SlackMessageFile = NonNullable<types.FileShareMessageEvent["files"]>[number];
type SlackFileDuration = Pick<NonNullable<webApi.FilesInfoResponse["file"]>, "duration_ms">;

const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 1, 2, 3]);

/** An MP3 shared into a direct message, with every field the event's `File` type requires. */
function audioFile(overrides: Partial<SlackMessageFile & SlackFileDuration> = {}) {
  return {
    id: "F0AUDIO1",
    created: 1764590000,
    name: "standup.mp3",
    title: "standup.mp3",
    mimetype: "audio/mpeg",
    filetype: "mp3",
    pretty_type: "MP3",
    editable: false,
    size: mp3.length,
    mode: "hosted",
    is_external: false,
    external_type: "",
    is_public: false,
    public_url_shared: false,
    display_as_bot: false,
    username: "",
    url_private: "https://files.slack.com/files-pri/T1-F0AUDIO1/standup.mp3",
    url_private_download: "https://files.slack.com/files-pri/T1-F0AUDIO1/download/standup.mp3",
    permalink: "https://example.slack.com/files/U1/F0AUDIO1/standup.mp3",
    channels: [],
    groups: [],
    duration_ms: 12_400,
    ...overrides,
  } satisfies SlackMessageFile & SlackFileDuration;
}

function fileShare(files: unknown[]) {
  return {
    team_id: "T1",
    event: {
      type: "message",
      subtype: "file_share",
      channel: "D1",
      channel_type: "im",
      user: "U1",
      text: "",
      ts: "1700000000.000100",
      files,
    },
  };
}

async function deliver(body: unknown) {
  const fetchMock = vi.fn(
    async (_url: string, _init: { headers: Record<string, string>; signal: AbortSignal }) =>
      new Response(mp3),
  );
  const adapter = new SlackAdapter({
    botToken: "xoxb-secret",
    appToken: "xapp-x",
    fetch: fetchMock as unknown as typeof fetch,
  });
  const events: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    events.push(event);
  });
  await adapter.connect();
  const listener = eventMock.mock.calls.find(([name]) => name === "message")?.[1] as (args: {
    body: unknown;
  }) => Promise<void>;
  await listener({ body });
  return { events, fetchMock };
}

beforeEach(() => {
  eventMock.mockClear();
});

describe("SlackAdapter inbound audio", () => {
  it("hands an audio file to the handler as event.audio, with its duration, not among files", async () => {
    const { events, fetchMock } = await deliver(fileShare([audioFile()]));

    expect(events[0]?.audio).toMatchObject({
      mediaType: "audio/mpeg",
      size: mp3.length,
      durationSeconds: 12,
    });
    expect(events[0]?.files).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the audio from url_private_download with the bot token, once", async () => {
    const { events, fetchMock } = await deliver(fileShare([audioFile()]));

    expect([...((await events[0]?.audio?.read()) ?? [])]).toEqual([...mp3]);
    await events[0]?.audio?.read();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://files.slack.com/files-pri/T1-F0AUDIO1/download/standup.mp3",
    );
    expect(fetchMock.mock.calls[0]?.[1].headers).toEqual({ authorization: "Bearer xoxb-secret" });
  });

  it("keeps a document among files and a second audio file there too", async () => {
    const { events } = await deliver(
      fileShare([
        audioFile({ id: "F1", name: "note.m4a", mimetype: "audio/mp4", filetype: "m4a" }),
        audioFile({ id: "F2", name: "notes.pdf", mimetype: "application/pdf", filetype: "pdf" }),
        audioFile({ id: "F3", name: "song.mp3" }),
      ]),
    );

    expect(events[0]?.audio?.mediaType).toBe("audio/mp4");
    expect(events[0]?.files?.map((file) => file.filename)).toEqual(["notes.pdf", "song.mp3"]);
  });

  it("never sends the token to a host other than files.slack.com", async () => {
    const { events, fetchMock } = await deliver(
      fileShare([
        audioFile({
          url_private: "https://example.com/standup.mp3",
          url_private_download: "https://example.com/download/standup.mp3",
        }),
      ]),
    );

    const error = await events[0]?.audio?.read().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as Error).message).toBe("slack audio not read: untrusted_host");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects with the status Slack answered, and never names the token", async () => {
    const fetchMock = vi.fn(async () => new Response("no", { status: 403 }));
    const adapter = new SlackAdapter({
      botToken: "xoxb-secret",
      appToken: "xapp-x",
      fetch: fetchMock as unknown as typeof fetch,
    });
    const events: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      events.push(event);
    });
    await adapter.connect();
    const listener = eventMock.mock.calls.find(([name]) => name === "message")?.[1] as (args: {
      body: unknown;
    }) => Promise<void>;
    await listener({ body: fileShare([audioFile()]) });

    const error = await events[0]?.audio?.read().catch((cause: unknown) => cause);
    expect((error as InboundAudioReadError).reason).toBe("download_status_403");
    expect((error as Error).message).not.toContain("xoxb-secret");
  });
});
