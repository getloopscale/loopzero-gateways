/**
 * The token Vonage signs a webhook with: a JWT, HS256 over the account's Signature Secret.
 *
 * `@vonage/server-sdk` does not export the check. Its `@vonage/jwt` has one, which looks at the
 * signature alone; `payload_hash` is what ties the token to this body.
 *
 * @internal
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function isSignedWebhook(token: string, secret: string, rawBody: string): boolean {
  const [header, payload, signature, ...rest] = token.split(".");
  if (secret === "" || header === undefined || payload === undefined) return false;
  if (signature === undefined || rest.length > 0) return false;
  if (decode(header)?.alg !== "HS256") return false;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  if (!sameBytes(expected, Buffer.from(signature, "base64url"))) return false;
  const claims = decode(payload);
  return claims !== undefined && !hasExpired(claims) && coversBody(claims, rawBody);
}

function hasExpired({ exp }: Record<string, unknown>): boolean {
  return exp !== undefined && !(typeof exp === "number" && exp * 1000 > Date.now());
}

function coversBody({ payload_hash: hash }: Record<string, unknown>, rawBody: string): boolean {
  if (hash === undefined) return true;
  if (typeof hash !== "string") return false;
  return sameBytes(createHash("sha256").update(rawBody).digest(), Buffer.from(hash, "hex"));
}

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function decode(part: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
