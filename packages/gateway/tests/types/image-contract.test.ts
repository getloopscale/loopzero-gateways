/**
 * The portable event may carry images read on demand. The type half is checked by `tsc --noEmit`,
 * which the package's `test` script runs before vitest.
 */

import { describe, expect, it } from "vitest";

import type { InboundImage, MessageEvent } from "../../src/index.js";

const pixel = new Uint8Array([137, 80, 78, 71]);

describe("images in the gateway contract", () => {
  it("an event may carry images read on demand, with media type, size and file name", async () => {
    const image: InboundImage = {
      read: async () => pixel,
      mediaType: "image/png",
      size: 4,
      filename: "pixel.png",
    };
    const event: MessageEvent = {
      id: "mm-1",
      platform: "mattermost",
      sender: { id: "u1" },
      channel: { id: "c1", type: "dm" },
      text: "",
      receivedAt: 0,
      images: [image],
      mattermost: { postId: "p1", channelId: "c1", teamId: "", channelType: "D", raw: {} },
    };

    expect(await event.images?.[0]?.read()).toBe(pixel);
    expect(event.images?.[0]).toMatchObject({
      mediaType: "image/png",
      size: 4,
      filename: "pixel.png",
    });
  });

  it("an image with no media type does not type-check", () => {
    // @ts-expect-error -- mediaType is required
    const image: InboundImage = { read: async () => pixel };
    expect(image.mediaType).toBeUndefined();
  });
});
