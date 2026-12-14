/**
 * The in-memory delivery ledger: one claim per key inside its window, the oldest key dropped past
 * capacity, release, and the arguments it refuses.
 */

import { describe, expect, it } from "vitest";

import { createMemoryDeliveryLedger } from "../../src/index.js";

describe("createMemoryDeliveryLedger", () => {
  it("claims a key once inside its window", async () => {
    const ledger = createMemoryDeliveryLedger({ now: () => 0 });
    expect(await ledger.claim("a", 1000)).toBe(true);
    expect(await ledger.claim("a", 1000)).toBe(false);
  });

  it("claims a key again once its window has passed", async () => {
    let clock = 0;
    const ledger = createMemoryDeliveryLedger({ now: () => clock });
    await ledger.claim("a", 1000);
    clock = 1000;
    expect(await ledger.claim("a", 1000)).toBe(true);
  });

  it("forgets the oldest key past its capacity", async () => {
    const ledger = createMemoryDeliveryLedger({ now: () => 0, maxEntries: 2 });
    await ledger.claim("a", 1000);
    await ledger.claim("b", 1000);
    await ledger.claim("c", 1000);
    expect(await ledger.claim("a", 1000)).toBe(true);
    expect(await ledger.claim("c", 1000)).toBe(false);
  });

  it("claims a released key again inside its window", async () => {
    const ledger = createMemoryDeliveryLedger({ now: () => 0 });
    await ledger.claim("a", 1000);
    await ledger.release("a");
    expect(await ledger.claim("a", 1000)).toBe(true);
  });

  it("refuses a window that is not positive", async () => {
    const ledger = createMemoryDeliveryLedger();
    await expect(ledger.claim("a", 0)).rejects.toThrow("ttlMs must be positive, got 0");
  });

  it("refuses a capacity that is not a positive integer", () => {
    expect(() => createMemoryDeliveryLedger({ maxEntries: 0 })).toThrow(
      "maxEntries must be a positive integer, got 0",
    );
  });
});
