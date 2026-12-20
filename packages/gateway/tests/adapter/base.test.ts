/**
 * Tests for `BasePlatformAdapter` contract (T1.2, ADR D172 + EC-H).
 */

import { describe, expect, it } from "vitest";
import type { OutboundMessage } from "../../src/adapter/base.js";
import { MockAdapter } from "./mock-adapter.js";

describe("BasePlatformAdapter (T1.2)", () => {
  it("react resolves react_unsupported by default, without throwing", async () => {
    const a = new MockAdapter();
    const r = await a.react("c", "1", "👀");
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe("react_unsupported");
  });
});

describe("refuseAttachments", () => {
  class Probe extends MockAdapter {
    constructor(override readonly supportsAttachments: boolean) {
      super();
    }
    check(attachments: unknown) {
      return this.refuseAttachments({
        channel: { id: "c" },
        text: "hi",
        attachments,
      } as unknown as OutboundMessage);
    }
  }
  const one = [{ kind: "image", data: new Uint8Array(1), mimeType: "image/png" }];

  it("refuses attachments when unsupported, passes absent, null and empty", () => {
    const a = new Probe(false);
    expect(a.check(one)).toEqual({
      ok: false,
      error: {
        code: "attachments_unsupported",
        message: "telegram adapter cannot send attachments",
      },
    });
    expect(a.check(undefined)).toBeUndefined();
    expect(a.check(null)).toBeUndefined();
    expect(a.check([])).toBeUndefined();
  });

  it("refuses a non-array value from a JavaScript caller", () => {
    expect(new Probe(false).check({})).toMatchObject({
      error: { code: "attachments_unsupported" },
    });
  });

  it("passes when attachments are supported", () => {
    expect(new Probe(true).check(one)).toBeUndefined();
  });
});
