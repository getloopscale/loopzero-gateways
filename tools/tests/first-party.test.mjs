import { describe, expect, it } from "vitest";

import { isFirstPartyPackage } from "../lib/first-party.mjs";

describe("isFirstPartyPackage", () => {
  it.each([
    "loopzero",
    "create-loopzero",
    "loopclaw",
    "loopzero-gateway",
    "loopzero-gateway-slack",
  ])("counts %s as a framework package", (name) => {
    expect(isFirstPartyPackage(name)).toBe(true);
  });

  it.each(["@slack/bolt", "loopzeroish", "loopclaw-extra", "@getloopscale/ui", "grammy"])(
    "counts %s as third-party",
    (name) => {
      expect(isFirstPartyPackage(name)).toBe(false);
    },
  );
});
