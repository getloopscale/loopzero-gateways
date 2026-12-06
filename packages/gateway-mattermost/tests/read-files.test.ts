import { describe, expect, it } from "vitest";

import { deferFiles, type FetchLike, FileReadError } from "../src/read-images.js";
import type { MattermostPost } from "../src/types.js";

const source = { baseUrl: "https://mm.example.org/", accessToken: "secret-token" };

const post = (files?: NonNullable<MattermostPost["metadata"]>["files"]): MattermostPost => ({
  id: "p1",
  user_id: "u1",
  channel_id: "c1",
  root_id: "",
  message: "summarise",
  create_at: 1,
  ...(files === undefined ? {} : { metadata: { files } }),
});

function recording(answer: () => Response) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    return answer();
  };
  return { calls, fetchImpl };
}

describe("deferFiles", () => {
  it("is undefined for a post whose files are all images", () => {
    expect(deferFiles(post([{ id: "f1", mime_type: "image/png" }]), source)).toBeUndefined();
    expect(deferFiles(post(), source)).toBeUndefined();
  });

  it("lists the non-image files with their type, size and name, and requests nothing", () => {
    const { calls, fetchImpl } = recording(() => new Response(""));
    const files = deferFiles(
      post([
        { id: "f1", name: "a.png", mime_type: "image/png" },
        { id: "f2", name: "report.pdf", mime_type: "Application/PDF", size: 4 },
        { id: "f3", name: "blob" },
      ]),
      source,
      fetchImpl,
    );

    expect(files?.map(({ mediaType, size, filename }) => ({ mediaType, size, filename }))).toEqual([
      { mediaType: "application/pdf", size: 4, filename: "report.pdf" },
      { mediaType: "application/octet-stream", size: undefined, filename: "blob" },
    ]);
    expect(calls).toEqual([]);
  });

  it("reads a file's bytes from the files endpoint once", async () => {
    const { calls, fetchImpl } = recording(() => new Response(new Uint8Array([7, 8])));
    const [file] = deferFiles(post([{ id: "f2", mime_type: "text/csv" }]), source, fetchImpl) ?? [];

    expect([...(await file!.read())]).toEqual([7, 8]);
    await file!.read();
    expect(calls).toEqual(["https://mm.example.org/api/v4/files/f2"]);
  });

  it("rejects a file the server reports over 100 MiB without a request", async () => {
    const { calls, fetchImpl } = recording(() => new Response(""));
    const [file] =
      deferFiles(
        post([{ id: "f9", mime_type: "video/mp4", size: 100 * 1024 * 1024 + 1 }]),
        source,
        fetchImpl,
      ) ?? [];

    await expect(file!.read()).rejects.toBeInstanceOf(FileReadError);
    expect(calls).toEqual([]);
  });

  it("rejects a failed download with the status and never the token", async () => {
    const { fetchImpl } = recording(() => new Response("no", { status: 404 }));
    const [file] = deferFiles(post([{ id: "f2", mime_type: "text/csv" }]), source, fetchImpl) ?? [];

    const read = file!.read();
    await expect(read).rejects.toThrow("file not read: Mattermost answered 404 for file f2");
    await expect(read).rejects.not.toThrow("secret-token");
  });
});
