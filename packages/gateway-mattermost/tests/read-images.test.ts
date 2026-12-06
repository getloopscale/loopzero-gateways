import { describe, expect, it } from "vitest";

import { deferImages, type FetchLike, ImageReadError } from "../src/read-images.js";
import type { MattermostPost } from "../src/types.js";

const source = { baseUrl: "https://mm.example.org/", accessToken: "secret-token" };

const post = (files?: NonNullable<MattermostPost["metadata"]>["files"]): MattermostPost => ({
  id: "p1",
  user_id: "u1",
  channel_id: "c1",
  root_id: "",
  message: "look",
  create_at: 1,
  ...(files === undefined ? {} : { metadata: { files } }),
});

function recording(answer: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; authorization: string | undefined }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, authorization: init.headers.authorization });
    return answer();
  };
  return { calls, fetchImpl };
}

describe("deferImages", () => {
  it("is undefined for a post with no image file", () => {
    expect(deferImages(post(), source)).toBeUndefined();
    expect(
      deferImages(post([{ id: "f1", name: "a.pdf", mime_type: "application/pdf" }]), source),
    ).toBeUndefined();
  });

  it("lists the image files in order, with their type, size and name, and requests nothing", () => {
    const { calls, fetchImpl } = recording(() => new Response(""));
    const images = deferImages(
      post([
        { id: "f1", name: "a.png", mime_type: "image/png", size: 3 },
        { id: "f2", name: "notes.txt", mime_type: "text/plain", size: 9 },
        { id: "f3", mime_type: "IMAGE/JPEG" },
      ]),
      source,
      fetchImpl,
    );
    expect(images?.map(({ mediaType, size, filename }) => ({ mediaType, size, filename }))).toEqual(
      [
        { mediaType: "image/png", size: 3, filename: "a.png" },
        { mediaType: "image/jpeg", size: undefined, filename: undefined },
      ],
    );
    expect(calls).toEqual([]);
  });

  it("reads the bytes from the files endpoint with the bot token, once", async () => {
    const { calls, fetchImpl } = recording(() => new Response(new Uint8Array([1, 2, 3])));
    const [image] =
      deferImages(post([{ id: "f 1", mime_type: "image/png" }]), source, fetchImpl) ?? [];
    expect([...(await image!.read())]).toEqual([1, 2, 3]);
    await image!.read();
    expect(calls).toEqual([
      { url: "https://mm.example.org/api/v4/files/f%201", authorization: "Bearer secret-token" },
    ]);
  });

  it("rejects with the status when the server refuses, and never names the token", async () => {
    const { fetchImpl } = recording(() => new Response("no", { status: 403 }));
    const [image] =
      deferImages(post([{ id: "f1", mime_type: "image/png" }]), source, fetchImpl) ?? [];
    const error = await image!.read().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ImageReadError);
    expect((error as Error).message).toBe("image not read: Mattermost answered 403 for file f1");
    expect((error as Error).message).not.toContain("secret-token");
  });

  it("rejects when the request itself fails", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("fetch failed: secret-token");
    };
    const [image] =
      deferImages(post([{ id: "f1", mime_type: "image/png" }]), source, fetchImpl) ?? [];
    await expect(image!.read()).rejects.toThrow(
      "image not read: request for file f1 failed (TypeError)",
    );
  });
});
