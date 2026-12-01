/**
 * The audio of an inbound Mattermost post (row H-2): the first `audio/*` file of
 * `metadata.files` becomes `event.audio`, read on demand from `GET /api/v4/files/<id>`.
 *
 * The file infos are typed by this package's `MattermostFileInfo`, the subset of the server's
 * `FileInfo` it reads; the live suite in `integration/tests/mattermost/inbound-audio.test.ts`
 * checks the same path against a real server.
 */

import { InboundAudioReadError } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { deferAudio } from "../src/read-audio.js";
import { deferFiles, type FetchLike } from "../src/read-images.js";
import type { MattermostFileInfo, MattermostPost } from "../src/types.js";

const source = { baseUrl: "https://mm.example.org/", accessToken: "secret-token" };

const post = (files?: ReadonlyArray<MattermostFileInfo>): MattermostPost => ({
  id: "p1",
  user_id: "u1",
  channel_id: "c1",
  root_id: "",
  message: "listen",
  create_at: 1,
  ...(files === undefined ? {} : { metadata: { files } }),
});

function recording(answer: () => Response) {
  const calls: Array<{ url: string; authorization: string | undefined }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, authorization: init.headers.authorization });
    return answer();
  };
  return { calls, fetchImpl };
}

describe("Mattermost inbound audio", () => {
  it("is undefined for a post with no audio file", () => {
    expect(deferAudio(post(), source)).toBeUndefined();
    expect(deferAudio(post([{ id: "f1", mime_type: "image/png" }]), source)).toBeUndefined();
    expect(deferAudio(post([{ id: "f1", mime_type: "video/mp4" }]), source)).toBeUndefined();
  });

  it("takes the first audio file, with its media type and size, and requests nothing", () => {
    const { calls, fetchImpl } = recording(() => new Response(""));
    const audio = deferAudio(
      post([
        { id: "f1", name: "a.pdf", mime_type: "application/pdf" },
        { id: "f2", name: "note.ogg", mime_type: "Audio/OGG", size: 5120 },
        { id: "f3", name: "song.mp3", mime_type: "audio/mpeg" },
      ]),
      source,
      fetchImpl,
    );
    expect(audio?.mediaType).toBe("audio/ogg");
    expect(audio?.size).toBe(5120);
    expect(audio?.durationSeconds).toBe(0);
    expect(calls).toEqual([]);
  });

  it("reads the bytes from the files endpoint with the bot token, once", async () => {
    const { calls, fetchImpl } = recording(() => new Response(Uint8Array.from([1, 2, 3])));
    const audio = deferAudio(post([{ id: "f 2", mime_type: "audio/ogg" }]), source, fetchImpl);
    expect([...(await audio!.read())]).toEqual([1, 2, 3]);
    await audio!.read();
    expect(calls).toEqual([
      { url: "https://mm.example.org/api/v4/files/f%202", authorization: "Bearer secret-token" },
    ]);
  });

  it("rejects with InboundAudioReadError naming the status and never the token", async () => {
    const { fetchImpl } = recording(() => new Response("no", { status: 403 }));
    const audio = deferAudio(post([{ id: "f1", mime_type: "audio/ogg" }]), source, fetchImpl);
    const error = await audio!.read().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as Error).message).toBe("mattermost audio not read: download_status_403");
    expect((error as Error).message).not.toContain("secret-token");
  });

  it("refuses an audio file reported over 20 MiB without a request", async () => {
    const { calls, fetchImpl } = recording(() => new Response(""));
    const audio = deferAudio(
      post([{ id: "f1", mime_type: "audio/wav", size: 20 * 1024 * 1024 + 1 }]),
      source,
      fetchImpl,
    );
    const error = await audio!.read().catch((cause: unknown) => cause);
    expect((error as InboundAudioReadError).reason).toBe("too_large");
    expect(calls).toEqual([]);
  });

  it("reads the FileInfo a real server listed for an uploaded WAV (recorded 2026-12-01)", () => {
    // `metadata.files[0]` of a post on mattermost/mattermost-preview:12.1.0, recorded from
    // GET /api/v4/channels/<id>/posts during the live run. Extra fields are kept as recorded.
    const recorded = {
      id: "mp336ao7zid15rwcu14wz3x6zy",
      user_id: "zize4ticifyb9mdak3g1gseg5o",
      post_id: "jdco7phwoiyb8jw5y8sqrgzshe",
      channel_id: "awr7r59qmpdgddr8oi4gef145h",
      create_at: 1796143042404,
      update_at: 1796143042404,
      delete_at: 0,
      name: "voice-note.wav",
      extension: "wav",
      size: 2044,
      mime_type: "audio/wav",
      mini_preview: null,
      remote_id: "",
      archived: false,
    } satisfies MattermostFileInfo & Record<string, unknown>;
    const audio = deferAudio(post([recorded]), source);
    expect(audio).toMatchObject({ mediaType: "audio/wav", size: 2044, durationSeconds: 0 });
  });

  it("leaves the audio file out of files, and keeps a second audio file there", () => {
    const files = deferFiles(
      post([
        { id: "f1", name: "note.ogg", mime_type: "audio/ogg" },
        { id: "f2", name: "report.pdf", mime_type: "application/pdf" },
        { id: "f3", name: "song.mp3", mime_type: "audio/mpeg" },
      ]),
      source,
    );
    expect(files?.map((file) => file.filename)).toEqual(["report.pdf", "song.mp3"]);
  });
});
