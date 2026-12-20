/**
 * An adapter that does not declare `supportsAttachments` inherits `false` from the base (B-674).
 * The probe below declares no `supportsAttachments`, so the assertion reads the base default.
 */

import { describe, expect, it } from "vitest";
import {
  BasePlatformAdapter,
  type OutboundMessage,
  type SendResult,
} from "../../src/adapter/base.js";
import type { MessageEvent } from "../../src/types/message-event.js";

class AttachmentProbe extends BasePlatformAdapter {
  override readonly platform = "sms" as const;

  override async connect(): Promise<boolean> {
    return true;
  }

  override async disconnect(): Promise<void> {
    /* nothing to close */
  }

  override async sendMessage(_out: OutboundMessage): Promise<SendResult> {
    return { ok: true, messageId: "sent-1" };
  }

  override onInbound(_handler: (event: MessageEvent) => Promise<void>): () => void {
    return () => undefined;
  }

  override async deliver(_event: MessageEvent): Promise<"ok" | "no_handler" | "handler_threw"> {
    return "no_handler";
  }
}

describe("the attachment contract", () => {
  it("the base declares supportsAttachments false", () => {
    expect(new AttachmentProbe().supportsAttachments).toBe(false);
  });
});
