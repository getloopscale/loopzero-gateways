import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PlivoBackend } from "../src/backend/plivo.js";
import { VonageBackend } from "../src/backend/vonage.js";

// Against the real provider packages: a mock of one hid that its check was called wrong.

const url = "https://example.test/sms/inbound";

describe("a Plivo callback", () => {
  const form = { From: "15550100001", Text: "a & b", To: "15550100002" };
  const nonce = "12345";
  /** What Plivo signs on a POST: the URL, the sorted form fields and the nonce. */
  const signature = createHmac("sha256", "token")
    .update(`${url}?From15550100001Texta & bTo15550100002.${nonce}`)
    .digest("base64");

  async function verify(fields: Record<string, string>, signed = signature) {
    const backend = new PlivoBackend({
      backend: "plivo",
      publicUrl: url,
      authId: "id",
      authToken: "token",
      fromNumber: "+15550100002",
    });
    await backend.connect();
    return backend.verifySignature({
      url,
      rawBody: new URLSearchParams(fields).toString(),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-plivo-signature-v3": signed,
        "x-plivo-signature-v3-nonce": nonce,
      },
    });
  }

  it("is accepted with the signature Plivo computes", async () => {
    expect(await verify(form)).toBe(true);
  });

  it("is refused when a field or the signature was changed", async () => {
    expect(await verify({ ...form, Text: "other" })).toBe(false);
    expect(await verify(form, "bm90IGl0")).toBe(false);
  });
});

describe("a Vonage callback", () => {
  const rawBody = JSON.stringify({ msisdn: "15550100001", to: "15550100002", text: "hi" });
  const payload_hash = createHash("sha256").update(rawBody).digest("hex");
  const now = () => Math.floor(Date.now() / 1000);

  function sign(claims: object, { alg = "HS256", secret = "signature-secret" } = {}) {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg, typ: "JWT" })}.${encode(claims)}`;
    const mac = createHmac("sha256", secret).update(unsigned).digest("base64url");
    return `${unsigned}.${alg === "none" ? "" : mac}`;
  }

  async function verify(authorization: string | undefined, body = rawBody) {
    const backend = new VonageBackend({
      backend: "vonage",
      publicUrl: url,
      apiKey: "key",
      apiSecret: "api-secret",
      signatureSecret: "signature-secret",
      fromNumber: "LoopZero",
    });
    await backend.connect();
    return backend.verifySignature({
      url,
      rawBody: body,
      headers: authorization === undefined ? {} : { authorization },
    });
  }

  it("is accepted when the Signature Secret signed this body", async () => {
    const token = sign({ iat: now(), iss: "Vonage", payload_hash });

    expect(await verify(`Bearer ${token}`)).toBe(true);
    expect(await verify(`bearer ${token}`)).toBe(true);
    expect(await verify(`Bearer ${token}`, rawBody.replace("hi", "bye"))).toBe(false);
  });

  it.each([
    ["no header", undefined],
    ["another scheme", "Basic abc123"],
    ["an empty token", "Bearer "],
    ["no JWT", "Bearer abc"],
    ["the API secret", `Bearer ${sign({ payload_hash }, { secret: "api-secret" })}`],
    ["no signature", `Bearer ${sign({ payload_hash }, { alg: "none" })}`],
    ["an expired token", `Bearer ${sign({ payload_hash, exp: now() - 60 })}`],
  ])("is refused with %s", async (_label, authorization) => {
    expect(await verify(authorization)).toBe(false);
  });
});
