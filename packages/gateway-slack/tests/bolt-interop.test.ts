/**
 * The shape of `@slack/bolt` as this adapter imports it.
 *
 * Deliberately does NOT mock Bolt — every other suite here does, which is right
 * for behaviour but means none of them can see the one thing that actually
 * broke: how the module is imported.
 *
 * Bolt v3 was CommonJS with the namespace as its default export, so
 * `import { App }` type-checked and was `undefined` at runtime; the adapter used
 * `import bolt from "@slack/bolt"; const { App } = bolt;` for that reason. Bolt
 * v5 makes the App class the default export and also exports it by name, so the
 * v3 form now yields `undefined` instead. The two are mutually exclusive, which
 * is why the peer range names one of them rather than both (#31).
 *
 * A mocked suite is blind to that. This constructs the real class through the
 * named import, so a future version bump that flips the module shape again fails
 * here rather than in a consumer's process.
 */

import { App } from "@slack/bolt";
import { describe, expect, it } from "vitest";

describe("@slack/bolt module interop", () => {
  it("constructs an App without opening a socket", () => {
    // The constructor only builds the receiver; nothing dials out until
    // start(). If a version bump ever changes that, this test hangs or throws
    // instead of a live suite discovering it against the real Slack API.
    const app = new App({
      token: "xoxb-not-a-real-token",
      appToken: "xapp-not-a-real-token",
      socketMode: true,
    });

    expect(app).toBeInstanceOf(App);
    expect(typeof app.start).toBe("function");
    expect(typeof app.stop).toBe("function");
    expect(typeof app.event).toBe("function");
  });
});
