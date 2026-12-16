/**
 * Plivo and Vonage post inbound numbers in international format, usually without the leading `+`
 * (`14155550101`). Reading those digits as a national number of `defaultCountry` gave a US sender
 * a German number when the adapter was configured for `DE`, and refused a UK number outright when
 * it was configured for `US`. Both providers' numbers are international whatever the adapter's
 * country, so `defaultCountry` must not touch them.
 */

import { describe, expect, it } from "vitest";

import { PlivoBackend } from "../src/backend/plivo.js";
import { VonageBackend } from "../src/backend/vonage.js";

const url = "https://example.test/sms/inbound";

function plivo(defaultCountry: string): PlivoBackend {
  return new PlivoBackend({
    backend: "plivo",
    publicUrl: url,
    authId: "MA",
    authToken: "t",
    fromNumber: "+15005550006",
    defaultCountry,
  });
}

function vonage(defaultCountry: string): VonageBackend {
  return new VonageBackend({
    backend: "vonage",
    publicUrl: url,
    apiKey: "key",
    apiSecret: "api-secret",
    signatureSecret: "signature-secret",
    fromNumber: "+15005550006",
    defaultCountry,
  });
}

function json(body: object) {
  return { url, headers: { "content-type": "application/json" }, rawBody: JSON.stringify(body) };
}

describe.each([
  ["DE", "14155550101", "15005550006", "+14155550101", "+15005550006"],
  ["US", "14155550101", "442079460018", "+14155550101", "+442079460018"],
])("with defaultCountry %s", (defaultCountry, from, to, fromE164, toE164) => {
  it("Plivo keeps unprefixed sender and recipient numbers international", () => {
    const inbound = plivo(defaultCountry).parseInbound(
      json({ From: from, To: to, Text: "hi", MessageUUID: "1" }),
    );

    expect([inbound.from, inbound.to]).toEqual([fromE164, toE164]);
  });

  it("Vonage keeps unprefixed sender and recipient numbers international", () => {
    const inbound = vonage(defaultCountry).parseInbound(
      json({ msisdn: from, to, text: "hi", messageId: "1" }),
    );

    expect([inbound.from, inbound.to]).toEqual([fromE164, toE164]);
  });

  it("Plivo and Vonage read a number that already has + the same way", () => {
    const fromPlivo = plivo(defaultCountry).parseInbound(
      json({ From: `+${from}`, To: `+${to}`, Text: "hi", MessageUUID: "1" }),
    );
    const fromVonage = vonage(defaultCountry).parseInbound(
      json({ msisdn: `+${from}`, to: `+${to}`, text: "hi", messageId: "1" }),
    );

    expect([fromPlivo.from, fromPlivo.to]).toEqual([fromE164, toE164]);
    expect([fromVonage.from, fromVonage.to]).toEqual([fromE164, toE164]);
  });
});

describe("an inbound number that is not a phone number", () => {
  it("is still refused", () => {
    expect(() =>
      plivo("US").parseInbound(json({ From: "12", To: "15005550006", MessageUUID: "1" })),
    ).toThrow(/invalid phone number/);
    expect(() => vonage("US").parseInbound(json({ msisdn: "", to: "15005550006" }))).toThrow(
      /phone number is empty/,
    );
  });
});
