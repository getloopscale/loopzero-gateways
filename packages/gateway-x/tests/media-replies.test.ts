/**
 * Replies with images, a GIF or an MP4 video, against a fake X API whose answers follow the shapes
 * of X's v2 reference (docs.x.com/x-api/media/*, docs.x.com/x-api/posts/create-post, read
 * 2026-12-01). Nothing here reaches api.x.com.
 */

import type { OutboundAttachment, OutboundMessage } from "loopzero-gateway";
import { describe, expect, it } from "vitest";
import type { XAdapterOptions, XFetch, XTweet } from "../src/index.js";
import { XAdapter } from "../src/index.js";

/** `ProcessingInfo` of the Finalize and Get Media Upload Status answers. */
interface ProcessingInfo {
  state: "pending" | "in_progress" | "succeeded" | "failed";
  check_after_secs?: number;
  progress_percent?: number;
}

/** `InitializeMediaUploadResponse`. */
interface InitializeMediaUploadResponse {
  data: { id: string; media_key: string; expires_after_secs: number };
}

/** `FinalizeMediaUploadResponse`. */
interface FinalizeMediaUploadResponse {
  data: {
    id: string;
    media_key: string;
    size: number;
    expires_after_secs: number;
    processing_info?: ProcessingInfo;
  };
}

/** `GetMediaUploadStatusResponse`. */
interface GetMediaUploadStatusResponse {
  data: { id: string; media_key: string; processing_info?: ProcessingInfo };
}

/** `CreatePostsResponse`. */
interface CreatePostsResponse {
  data: { id: string; text: string };
}

/** The RFC 7807 `Problem` X answers a refusal with. */
interface Problem {
  title: string;
  detail: string;
  type: string;
  status: number;
}

/** The body `POST /2/tweets` receives (`CreatePostsRequest`, the fields this adapter sets). */
interface CreatePostsRequest {
  text?: string;
  reply: { in_reply_to_tweet_id: string };
  media?: { media_ids: string[] };
}

/** The JSON body of `POST /2/media/upload/{id}/append`. */
interface AppendMediaUploadRequest {
  segment_index: number;
  media: string;
}

/** The JSON body of `POST /2/media/upload/initialize`. */
interface InitializeMediaUploadRequest {
  media_type: string;
  total_bytes: number;
  media_category: string;
}

interface Call {
  method: string;
  url: string;
  body: string | undefined;
}

interface Script {
  /** The `processing_info` states Finalize then each status check reports, in order. */
  processing?: ProcessingInfo[];
  /** HTTP status Initialize answers; 200 when absent. */
  initStatus?: number;
}

function fakeX(script: Script = {}) {
  const calls: Call[] = [];
  let mediaCount = 0;
  let posted = 0;
  const processing = [...(script.processing ?? [])];
  const answer = (status: number, body: unknown) => ({
    status,
    text: async () => JSON.stringify(body),
  });
  type Answer = ReturnType<typeof answer>;
  const mentions = (): Answer => {
    const mention: XTweet = {
      id: "9",
      text: "@loopclaw show me",
      author_id: "1",
      conversation_id: "conv",
    };
    return answer(200, {
      data: [mention],
      includes: { users: [{ id: "1", username: "alice" }] },
      meta: { newest_id: "9" },
    });
  };
  const initialize = (): Answer => {
    if (script.initStatus !== undefined && script.initStatus !== 200) {
      const problem: Problem = {
        title: "Forbidden",
        detail: "You are not permitted to perform this action.",
        type: "about:blank",
        status: script.initStatus,
      };
      return answer(script.initStatus, problem);
    }
    mediaCount += 1;
    const init: InitializeMediaUploadResponse = {
      data: { id: `m${mediaCount}`, media_key: `3_m${mediaCount}`, expires_after_secs: 86400 },
    };
    return answer(200, init);
  };
  const finalize = (url: URL): Answer => {
    const id = url.pathname.split("/")[4] ?? "";
    const info = processing.shift();
    const body: FinalizeMediaUploadResponse = {
      data: {
        id,
        media_key: `3_${id}`,
        size: 1,
        expires_after_secs: 86400,
        ...(info === undefined ? {} : { processing_info: info }),
      },
    };
    return answer(200, body);
  };
  const status = (url: URL): Answer => {
    const id = url.searchParams.get("media_id") ?? "";
    const info = processing.shift();
    const body: GetMediaUploadStatusResponse = {
      data: { id, media_key: `3_${id}`, ...(info === undefined ? {} : { processing_info: info }) },
    };
    return answer(200, body);
  };
  const createPost = (body: string | undefined): Answer => {
    posted += 1;
    const sent = JSON.parse(body ?? "{}") as CreatePostsRequest;
    const created: CreatePostsResponse = { data: { id: `reply${posted}`, text: sent.text ?? "" } };
    return answer(201, created);
  };
  /** Each route: whether it matches `METHOD path`, and its answer. */
  const routes: ReadonlyArray<
    [(key: string) => boolean, (url: URL, body: string | undefined) => Answer]
  > = [
    [
      (k) => k === "POST /2/oauth2/token",
      () => answer(200, { access_token: "at", expires_in: 7200 }),
    ],
    [(k) => k.endsWith("/mentions"), mentions],
    [(k) => k === "POST /2/media/upload/initialize", initialize],
    [(k) => k.endsWith("/append"), () => answer(200, {})],
    [(k) => k.endsWith("/finalize"), finalize],
    [(k) => k === "GET /2/media/upload", status],
    [(k) => k === "POST /2/tweets", (_url, body) => createPost(body)],
  ];
  const route = (url: string, method: string, body: string | undefined): Answer => {
    const parsed = new URL(url);
    const key = `${method} ${parsed.pathname}`;
    const handler = routes.find(([matches]) => matches(key))?.[1];
    return handler === undefined
      ? answer(404, { title: "Not Found", detail: key, type: "about:blank", status: 404 })
      : handler(parsed, body);
  };
  const fetchFake: XFetch = async (url, init) => {
    calls.push({ method: init.method, url, body: init.body });
    return route(url, init.method, init.body);
  };
  const posts = () =>
    calls
      .filter((c) => c.method === "POST" && new URL(c.url).pathname === "/2/tweets")
      .map((c) => JSON.parse(c.body ?? "{}") as CreatePostsRequest);
  const mediaCalls = () => calls.filter((c) => new URL(c.url).pathname.startsWith("/2/media/"));
  return { fetchFake, calls, posts, mediaCalls };
}

async function connected(fetchFake: XFetch, extra: Partial<XAdapterOptions> = {}) {
  const waits: number[] = [];
  const adapter = new XAdapter({
    userId: "100",
    username: "@loopclaw",
    clientId: "cid",
    clientSecret: "csec",
    refreshToken: "rt0",
    allowFrom: ["alice"],
    pollIntervalMs: 0,
    fetch: fetchFake,
    wait: async (ms) => void waits.push(ms),
    ...extra,
  });
  adapter.onInbound(async () => undefined);
  expect(await adapter.connect()).toBe(true);
  return { adapter, waits };
}

/** A connected adapter with mention 9 delivered by a poll, so a reply has a target. */
async function answering(fetchFake: XFetch) {
  const ready = await connected(fetchFake);
  // The fake answers every mentions read with mention 9, so this poll delivers it.
  expect(await ready.adapter.poll()).toBe(1);
  return ready;
}

const channel = { id: "conv", type: "group" as const };

const png = (bytes: number): OutboundAttachment => ({
  kind: "image",
  mediaType: "image/png",
  data: new Uint8Array(bytes).fill(7),
});

function send(adapter: XAdapter, text: string, attachments: OutboundAttachment[], replyTo = "9") {
  const out: OutboundMessage = { channel, text, replyTo, attachments };
  return adapter.sendMessage(out);
}

describe("XAdapter media replies", () => {
  it("uploads an image and attaches its media id to the reply", async () => {
    const x = fakeX();
    const { adapter } = await answering(x.fetchFake);
    const result = await send(adapter, "here it is", [png(10)]);
    expect(result).toEqual({ ok: true, messageId: "reply1" });
    const init = x.mediaCalls()[0];
    expect(init?.url).toBe("https://api.x.com/2/media/upload/initialize");
    expect(JSON.parse(init?.body ?? "{}") as InitializeMediaUploadRequest).toEqual({
      media_type: "image/png",
      total_bytes: 10,
      media_category: "tweet_image",
    });
    const append = JSON.parse(x.mediaCalls()[1]?.body ?? "{}") as AppendMediaUploadRequest;
    expect(append.segment_index).toBe(0);
    expect(Buffer.from(append.media, "base64")).toEqual(Buffer.from(new Uint8Array(10).fill(7)));
    expect(x.posts()).toEqual([
      { text: "here it is", reply: { in_reply_to_tweet_id: "9" }, media: { media_ids: ["m1"] } },
    ]);
  });

  it("uploads an MP4 in 4 MiB segments and waits for processing before posting", async () => {
    const x = fakeX({
      processing: [
        { state: "pending", check_after_secs: 2 },
        { state: "in_progress", check_after_secs: 3, progress_percent: 40 },
        { state: "succeeded", progress_percent: 100 },
      ],
    });
    const { adapter, waits } = await answering(x.fetchFake);
    const video = new Blob([new Uint8Array(9 * 1024 * 1024).fill(1)], { type: "video/mp4" });
    const result = await send(adapter, "clip", [
      { kind: "file", filename: "clip.mp4", mediaType: "video/mp4", data: video },
    ]);
    expect(result.ok).toBe(true);
    const paths = x.mediaCalls().map((c) => `${c.method} ${new URL(c.url).pathname}`);
    expect(paths).toEqual([
      "POST /2/media/upload/initialize",
      "POST /2/media/upload/m1/append",
      "POST /2/media/upload/m1/append",
      "POST /2/media/upload/m1/append",
      "POST /2/media/upload/m1/finalize",
      "GET /2/media/upload",
      "GET /2/media/upload",
    ]);
    const segments = x
      .mediaCalls()
      .filter((c) => c.url.endsWith("/append"))
      .map((c) => JSON.parse(c.body ?? "{}") as AppendMediaUploadRequest)
      .map((a) => [a.segment_index, Buffer.from(a.media, "base64").length]);
    expect(segments).toEqual([
      [0, 4 * 1024 * 1024],
      [1, 4 * 1024 * 1024],
      [2, 1024 * 1024],
    ]);
    expect(JSON.parse(x.mediaCalls()[0]?.body ?? "{}")).toMatchObject({
      media_type: "video/mp4",
      media_category: "tweet_video",
    });
    expect(new URL(x.mediaCalls()[5]?.url ?? "").searchParams.get("command")).toBe("STATUS");
    expect(waits).toEqual([2000, 3000]);
    expect(x.posts()[0]?.media).toEqual({ media_ids: ["m1"] });
  });

  it("uploads a GIF as tweet_gif", async () => {
    const x = fakeX({ processing: [{ state: "succeeded" }] });
    const { adapter } = await answering(x.fetchFake);
    const gif: OutboundAttachment = {
      kind: "image",
      mediaType: "image/gif",
      data: new Uint8Array(5),
    };
    expect((await send(adapter, "", [gif])).ok).toBe(true);
    expect(JSON.parse(x.mediaCalls()[0]?.body ?? "{}")).toMatchObject({
      media_type: "image/gif",
      media_category: "tweet_gif",
    });
    expect(x.posts()).toEqual([
      { reply: { in_reply_to_tweet_id: "9" }, media: { media_ids: ["m1"] } },
    ]);
  });

  it("refuses mixing a GIF or video with other media, and a fifth image, with no request", async () => {
    const x = fakeX();
    const { adapter } = await answering(x.fetchFake);
    const before = x.calls.length;
    const gif: OutboundAttachment = {
      kind: "image",
      mediaType: "image/gif",
      data: new Uint8Array(5),
    };
    const mixed = await send(adapter, "x", [gif, png(3)]);
    expect(mixed.error?.code).toBe("invalid_attachment");
    expect(mixed.error?.message).toMatch(/one GIF or one video/);
    const five = await send(adapter, "x", [png(1), png(1), png(1), png(1), png(1)]);
    expect(five.error?.code).toBe("invalid_attachment");
    expect(x.calls.length).toBe(before);
  });

  it("refuses an oversize image or video, audio, and a PDF, with no request", async () => {
    const x = fakeX();
    const { adapter } = await answering(x.fetchFake);
    const before = x.calls.length;
    expect((await send(adapter, "x", [png(5 * 1024 * 1024 + 1)])).error?.code).toBe(
      "attachment_too_large",
    );
    const bigVideo = { size: 100 * 1024 * 1024 + 1, stream: () => new Blob([]).stream() };
    expect(
      (
        await send(adapter, "x", [
          { kind: "file", filename: "big.mp4", mediaType: "video/mp4", data: bigVideo },
        ])
      ).error?.code,
    ).toBe("attachment_too_large");
    const audio: OutboundAttachment = {
      kind: "audio",
      mediaType: "audio/ogg",
      data: new Uint8Array(2),
    };
    expect((await send(adapter, "x", [audio])).error?.code).toBe("attachments_unsupported");
    const pdf: OutboundAttachment = {
      kind: "file",
      filename: "a.pdf",
      mediaType: "application/pdf",
      data: new Uint8Array(2),
    };
    expect((await send(adapter, "x", [pdf])).error?.code).toBe("attachments_unsupported");
    expect(x.calls.length).toBe(before);
  });

  it("maps a 403 on upload to permission_denied naming media.write, and posts nothing", async () => {
    const x = fakeX({ initStatus: 403 });
    const { adapter } = await answering(x.fetchFake);
    const result = await send(adapter, "here", [png(4)]);
    expect(result.error?.code).toBe("permission_denied");
    expect(result.error?.message).toMatch(/media\.write/);
    expect(x.posts()).toEqual([]);
  });

  it("answers media_processing_failed when X fails to process the video, and posts nothing", async () => {
    const x = fakeX({
      processing: [{ state: "in_progress", check_after_secs: 1 }, { state: "failed" }],
    });
    const { adapter } = await answering(x.fetchFake);
    const result = await send(adapter, "clip", [
      { kind: "file", filename: "c.mp4", mediaType: "video/mp4", data: new Uint8Array(8) },
    ]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("media_processing_failed");
    expect(result.error?.platformCode).toBe("m1");
    expect(x.posts()).toEqual([]);
  });

  it("gives up with media_processing_failed after five minutes of processing, posting nothing", async () => {
    const x = fakeX({
      processing: [
        { state: "in_progress", check_after_secs: 200 },
        { state: "in_progress", check_after_secs: 200 },
      ],
    });
    const { adapter, waits } = await answering(x.fetchFake);
    const result = await send(adapter, "clip", [
      { kind: "file", filename: "c.mp4", mediaType: "video/mp4", data: new Uint8Array(8) },
    ]);
    expect(result.error?.code).toBe("media_processing_failed");
    expect(result.error?.message).toMatch(/still processing/);
    expect(waits).toEqual([200_000]);
    expect(x.posts()).toEqual([]);
  });

  it("keeps the media on the first post when a long text is split into a chain", async () => {
    const x = fakeX();
    const { adapter } = await answering(x.fetchFake);
    const result = await send(adapter, "word ".repeat(100).trim(), [png(2), png(3)]);
    expect(result.ok).toBe(true);
    const posts = x.posts();
    expect(posts.length).toBeGreaterThan(1);
    expect(posts[0]?.media).toEqual({ media_ids: ["m1", "m2"] });
    expect(posts.slice(1).every((p) => p.media === undefined)).toBe(true);
    expect(posts[1]?.reply.in_reply_to_tweet_id).toBe("reply1");
  });

  it("uploads nothing when the reply has no delivered mention to go to", async () => {
    const x = fakeX();
    const { adapter } = await connected(x.fetchFake);
    const result = await send(adapter, "x", [png(2)], "12345");
    expect(result.error?.code).toBe("invalid_reply_target");
    expect(x.mediaCalls()).toEqual([]);
  });
});

describe("XAdapter media capabilities", () => {
  it("reports images and MP4 files, with the file limit", () => {
    const c = new XAdapter({
      userId: "1",
      username: "@b",
      clientId: "c",
      clientSecret: "s",
      refreshToken: "r",
      allowFrom: ["@a"],
    }).capabilities;
    expect(c.attachments).toEqual(["image", "file"]);
    expect(c.files).toEqual({ maxBytes: 100 * 1024 * 1024, mediaTypes: ["video/mp4"] });
  });
});
