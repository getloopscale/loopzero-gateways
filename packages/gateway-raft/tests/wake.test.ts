/**
 * The wake-hint rules on their own: which payloads are accepted, which targets a send takes, and
 * the replay window.
 */

import { describe, expect, it } from "vitest";

import { isRaftSendTarget, parseWakeHint } from "../src/index.js";
import { WakeReplayGuard } from "../src/wake.js";

describe("parseWakeHint", () => {
  it("reads the event id from the first id field present, in the documented order", () => {
    expect(parseWakeHint({ id: "z", eventId: "a" })).toMatchObject({ eventId: "a" });
    expect(parseWakeHint({ delivery_id: 42 })).toMatchObject({ eventId: "42" });
  });

  it("keeps a target only when it is a Raft send target", () => {
    expect(parseWakeHint({ id: "1", target: "dm:@peer:0a1b2c3d" })).toMatchObject({
      target: "dm:@peer:0a1b2c3d",
    });
    expect(parseWakeHint({ id: "1", target: null })).not.toHaveProperty("target");
    expect(parseWakeHint({ id: "1", target: "agent-event:ab12cd34" })).not.toHaveProperty("target");
  });

  it("refuses a payload without an id, with content, or that is not an object", () => {
    expect(parseWakeHint({ target: "#x" })).toMatchObject({ reason: "no_event_id" });
    expect(parseWakeHint({ id: "1", Body: "x" })).toMatchObject({ reason: "carries_content" });
    expect(parseWakeHint(["id"])).toMatchObject({ reason: "not_an_object" });
    expect(parseWakeHint(null)).toMatchObject({ reason: "not_an_object" });
  });
});

describe("isRaftSendTarget", () => {
  it("accepts the four documented target forms and nothing else", () => {
    for (const target of ["#general", "#general:0a1b2c3d", "dm:@richard", "dm:@richard:0a1b2c3d"]) {
      expect(isRaftSendTarget(target)).toBe(true);
    }
    for (const target of ["general", "#", "dm:richard", "#a b", "", "raft:main"]) {
      expect(isRaftSendTarget(target)).toBe(false);
    }
  });
});

describe("WakeReplayGuard", () => {
  it("claims an id once inside the window and again after it", () => {
    let now = 0;
    const guard = new WakeReplayGuard(() => now, 1000);
    expect(guard.claim("a")).toBe(true);
    expect(guard.claim("a")).toBe(false);
    now = 1001;
    expect(guard.claim("a")).toBe(true);
  });

  it("forgets the oldest id past its capacity", () => {
    const guard = new WakeReplayGuard(() => 0, 1000, 2);
    guard.claim("a");
    guard.claim("b");
    guard.claim("c");
    expect(guard.claim("a")).toBe(true);
    expect(guard.claim("c")).toBe(false);
  });
});
