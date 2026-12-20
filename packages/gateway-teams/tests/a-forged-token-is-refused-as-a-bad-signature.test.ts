/**
 * A token whose signature bytes no key produced is refused by the verifier as a bad signature
 * whichever listed `kid` it names.
 */

import { afterEach, describe, expect, it } from "vitest";
import { acceptingValidatorModule, activityRequest } from "./helpers/claim-fixtures.js";
import { CLIENT_ID, type KeyServer, startKeyServer } from "./helpers/key-server.js";
import { verifierUnderTest } from "./helpers/verifier-under-test.js";

const BAD_SIGNATURE = "signature does not verify";

/**
 * The verifier's answer to a forgery naming `kid`, and how often the SDK validator was asked. A
 * stand-in validator accepts everything, so only the verifier's own signature check can refuse,
 * and the SDK middleware is never imported.
 */
async function verifyForgery(ks: KeyServer, kid: string) {
  const sdk = acceptingValidatorModule();
  const verify = verifierUnderTest({
    clientId: CLIENT_ID,
    cloud: ks.cloud,
    validatorModule: sdk.module,
  });
  const res = await verify(activityRequest(ks.forgeToken({}, { kid })));
  return { res, sdkChecks: sdk.calls.check };
}

const REFUSED_AS_BAD_SIGNATURE = {
  res: { ok: false, reason: "invalid_token", message: expect.stringContaining(BAD_SIGNATURE) },
  sdkChecks: 0,
};

describe("a forged token from the key server", () => {
  let ks: KeyServer | undefined;

  afterEach(async () => {
    await ks?.close();
    ks = undefined;
  });

  it("is refused as a bad signature when it names a listed kid", async () => {
    ks = await startKeyServer({ extraKeys: 1 });
    // Oldest first: index 0 is the extra key, not the one the server signs with.
    const listed = ks.publishedKids()[0] as string;
    expect(listed).not.toBe(ks.publishedKids().at(-1));

    expect(await verifyForgery(ks, listed)).toMatchObject(REFUSED_AS_BAD_SIGNATURE);
  });

  it("is refused as a bad signature when it names the kid the server signs with now", async () => {
    ks = await startKeyServer({ extraKeys: 1 });
    const current = ks.publishedKids().at(-1) as string;

    expect(await verifyForgery(ks, current)).toMatchObject(REFUSED_AS_BAD_SIGNATURE);
  });
});
