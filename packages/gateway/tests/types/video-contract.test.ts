/**
 * An outbound message may carry a video clip that the chat plays in place, as a generated clip
 * should, rather than a file to download.
 *
 * `video` is newer than every adapter written before it, so the core refuses it for an adapter
 * whose `capabilities.attachments` does not list it, before the adapter is called, the way it
 * refuses a file to an adapter without `fileUpload`. A caller that gets `attachments_unsupported`
 * can send the same bytes again as a file.
 */

import { describe, expect, it } from "vitest";

import type { OutboundAttachment, SendResult } from "../../src/adapter/base.js";
import type { MessageEvent } from "../../src/index.js";
import { GatewayRunner } from "../../src/runner/gateway-runner.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

const clip = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

const event: MessageEvent = {
  id: "tg-1",
  platform: "telegram",
  sender: { id: "100" },
  channel: { id: "1", type: "dm" },
  text: "make a clip",
  receivedAt: 0,
  telegram: { chatId: 1, messageId: 1, raw: {} },
};

const video: OutboundAttachment = {
  kind: "video",
  mediaType: "video/mp4",
  data: clip,
  filename: "clip.mp4",
};

/** Sends images and audio, as every adapter written before the video kind does. */
class ImageAndAudioAdapter extends MockAdapter {
  override readonly supportsAttachments = true;
  protected override readonly attachmentKinds = ["image", "audio"] as const;
}

/** Declares the video kind, as an adapter whose platform plays a clip in the chat does. */
class VideoAdapter extends MockAdapter {
  override readonly supportsAttachments = true;
  protected override readonly attachmentKinds = ["image", "audio", "video"] as const;
}

async function replyWith(
  adapter: MockAdapter,
  attachment: OutboundAttachment,
): Promise<SendResult> {
  const replies: SendResult[] = [];
  const runner = new GatewayRunner({
    adapters: [adapter],
    handler: async (_event, ctx) => {
      replies.push(await ctx.reply("here it is", { attachments: [attachment] }));
    },
  });
  await runner.start();
  await adapter.emit(event);
  await runner.stop();
  return replies[0] as SendResult;
}

describe("video in the gateway contract", () => {
  it("an adapter that lists the video kind receives the clip with the same bytes", async () => {
    const adapter = new VideoAdapter("telegram");

    const result = await replyWith(adapter, video);

    expect(result.ok).toBe(true);
    expect(adapter.capabilities.attachments).toContain("video");
    const sent = adapter.sent[0]?.attachments?.[0];
    expect(sent?.kind).toBe("video");
    expect(sent?.data).toBe(clip);
  });

  it("an adapter that sends attachments but not video is never called, and the reply says attachments_unsupported", async () => {
    const adapter = new ImageAndAudioAdapter("telegram");

    const result = await replyWith(adapter, video);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "attachments_unsupported",
        message: "telegram adapter cannot send video",
      },
    });
    expect(adapter.sendAttempts).toBe(0);
  });

  it("the default kinds of an adapter that sends attachments do not include video", () => {
    class Default extends MockAdapter {
      override readonly supportsAttachments = true;
    }

    expect(new Default("telegram").capabilities.attachments).not.toContain("video");
  });
});
