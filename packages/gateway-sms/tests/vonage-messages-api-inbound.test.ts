/**
 * Vonage posts inbound SMS in two shapes. The older SMS API names the provider id `messageId`; the
 * Messages API names it `message_uuid`. Reading only the first gave every Messages API event an
 * empty id, so a consumer could neither deduplicate a retried webhook nor match the provider record.
 */

import { describe, expect, it } from "vitest";

import { VonageBackend } from "../src/backend/vonage.js";
import { inboundToMessageEvent } from "../src/normalize.js";

const url = "https://example.test/sms/vonage";
const uuid = "12345678-1234-4123-8123-123456789abc";

const backend = new VonageBackend({
  backend: "vonage",
  publicUrl: url,
  apiKey: "key",
  apiSecret: "api-secret",
  signatureSecret: "signature-secret",
  fromNumber: "+15005550006",
});

function parse(body: object) {
  return backend.parseInbound({
    url,
    headers: { "content-type": "application/json" },
    rawBody: JSON.stringify(body),
  });
}

describe("a Vonage Messages API inbound SMS", () => {
  const body = {
    channel: "sms",
    message_type: "text",
    text: "hello",
    from: "14155550101",
    to: "15005550006",
    message_uuid: uuid,
  };

  it("carries message_uuid as the provider message id", () => {
    expect(parse(body).messageId).toBe(uuid);
  });

  it("gives the canonical event that id as its own id and sms.messageId", () => {
    const event = inboundToMessageEvent(parse(body), "vonage");

    expect([event.id, event.sms.messageId]).toEqual([uuid, uuid]);
  });
});

describe("a Vonage SMS API inbound message", () => {
  it.each(["messageId", "message-id"])("still reads %s", (key) => {
    expect(
      parse({ msisdn: "14155550101", to: "15005550006", text: "hi", [key]: uuid }).messageId,
    ).toBe(uuid);
  });
});
