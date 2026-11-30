import type { InboundImage, MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";
import { messageFor } from "../src/inbound-images.js";
import { createAgentHandler, MAX_INBOUND_IMAGE_BYTES, MAX_INBOUND_IMAGES } from "../src/index.js";

const event = (text: string, images?: InboundImage[]): MessageEvent =>
  ({
    id: "mm-1",
    platform: "mattermost",
    sender: { id: "u1" },
    channel: { id: "c1", type: "dm" },
    text,
    receivedAt: 0,
    ...(images === undefined ? {} : { images }),
    mattermost: { postId: "p1", channelId: "c1", teamId: "", channelType: "D", raw: {} },
  }) as MessageEvent;

const image = (bytes: number[], extra: Partial<InboundImage> = {}): InboundImage => ({
  read: async () => new Uint8Array(bytes),
  mediaType: "image/png",
  ...extra,
});

describe("messageFor", () => {
  it("is the prompt alone for an event with no image", async () => {
    expect(await messageFor("hi", event("hi"))).toBe("hi");
    expect(await messageFor("hi", event("hi", []))).toBe("hi");
  });

  it("carries each image as base64 with its media type, in order", async () => {
    const message = await messageFor(
      "what is this?",
      event("", [image([1, 2, 3]), image([4], { mediaType: "image/jpeg" })]),
    );
    expect(message).toEqual({
      text: "what is this?",
      images: [
        { data: "AQID", mimeType: "image/png" },
        { data: "BA==", mimeType: "image/jpeg" },
      ],
    });
  });

  it("names an image that could not be read and keeps the ones that could", async () => {
    const broken = image([], {
      read: async () => {
        throw new Error("image not read: Mattermost answered 403 for file f1");
      },
    });
    expect(await messageFor("look", event("", [broken, image([1])]))).toEqual({
      text: "look\n\n[An attached image could not be read: image not read: Mattermost answered 403 for file f1]",
      images: [{ data: "AQ==", mimeType: "image/png" }],
    });
  });

  it("is text alone, with the reason, when no image could be read", async () => {
    const broken = image([], {
      read: async () => {
        throw new Error("gone");
      },
    });
    expect(await messageFor("", event("", [broken]))).toBe(
      "[An attached image could not be read: gone]",
    );
  });

  it("leaves out an image over the size bound without reading it", async () => {
    let reads = 0;
    const huge = image([1], {
      size: MAX_INBOUND_IMAGE_BYTES + 1,
      read: async () => {
        reads += 1;
        return new Uint8Array([1]);
      },
    });
    expect(await messageFor("x", event("", [huge]))).toBe(
      `x\n\n[An attached image of ${MAX_INBOUND_IMAGE_BYTES + 1} bytes was left out: at most 5 MiB each is read.]`,
    );
    expect(reads).toBe(0);
  });

  it("reads at most the count limit and says how many were left out", async () => {
    const many = Array.from({ length: MAX_INBOUND_IMAGES + 2 }, (_, index) => image([index]));
    const message = await messageFor("album", event("", many));
    expect(message).toMatchObject({
      text: `album\n\n[2 more attached images were left out: at most ${MAX_INBOUND_IMAGES} are read per message.]`,
    });
    expect((message as { images: unknown[] }).images).toHaveLength(MAX_INBOUND_IMAGES);
  });
});

describe("createAgentHandler with an event that carries images", () => {
  const run = {
    stream: () =>
      (async function* () {
        yield { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } };
      })(),
    wait: async () => ({ status: "finished" }),
  };
  const ctx = { reply: async () => ({ ok: true, messageId: "m1" }) } as never;

  async function sentFor(options: { readImages?: boolean }, images: InboundImage[]) {
    const sent: unknown[] = [];
    const handler = createAgentHandler({
      agentFor: async () => ({
        agent: {
          send: async (message) => {
            sent.push(message);
            return run as never;
          },
        },
        release: () => undefined,
      }),
      ...options,
    });
    await handler(event("describe", images), ctx);
    return sent;
  }

  it("sends the prompt with the images", async () => {
    expect(await sentFor({}, [image([1, 2, 3])])).toEqual([
      { text: "describe", images: [{ data: "AQID", mimeType: "image/png" }] },
    ]);
  });

  it("sends the prompt alone and downloads nothing when readImages is false", async () => {
    let reads = 0;
    const counted = image([1], {
      read: async () => {
        reads += 1;
        return new Uint8Array([1]);
      },
    });
    expect(await sentFor({ readImages: false }, [counted])).toEqual(["describe"]);
    expect(reads).toBe(0);
  });
});
