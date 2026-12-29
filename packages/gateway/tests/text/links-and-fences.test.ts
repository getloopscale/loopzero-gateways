import { describe, expect, it } from "vitest";

import { channelRendering, toDialect } from "../../src/index.js";

const on = (platform: Parameters<typeof channelRendering>[0], text: string) =>
  channelRendering(platform).translate(text);

const LINK = "Opened [PR #10](https://github.com/o/r/pull/10).";
const BLOCK = 'Before\n\n```json\n{ "a": "**b** [c](https://d.example)" }\n```\n\nAfter';
const CODE = '{ "a": "**b** [c](https://d.example)" }';

describe("a link", () => {
  it.each(["telegram", "whatsapp", "sms", "irc"] as const)(
    "shows its address on %s",
    (platform) => {
      expect(on(platform, LINK)).toBe("Opened PR #10 (https://github.com/o/r/pull/10).");
    },
  );

  it("is a link on Slack", () => {
    expect(on("slack", LINK)).toBe("Opened <https://github.com/o/r/pull/10|PR #10>.");
  });

  it("is left to a platform that renders markdown", () => {
    expect(on("discord", LINK)).toBe(LINK);
  });

  it("is written once when its text is the address, and keeps an image's description", () => {
    expect(on("telegram", "[https://a.example](https://a.example)")).toBe("https://a.example");
    expect(on("telegram", "![A chart](https://a.example/c.png)")).toBe(
      "A chart (https://a.example/c.png)",
    );
  });

  it("keeps the emphasis around it and in its text", () => {
    expect(on("whatsapp", "**[PR](https://a.example/x)**")).toBe("*PR (https://a.example/x)*");
    expect(on("telegram", "[**PR**](https://a.example/x)")).toBe("PR (https://a.example/x)");
  });

  it("keeps an address that holds parentheses whole", () => {
    expect(on("telegram", "[C](https://a.example/C_(lang))")).toBe(
      "C (https://a.example/C_(lang))",
    );
  });

  it("is only what points to the web", () => {
    expect(on("telegram", "call handlers[name](event)")).toBe("call handlers[name](event)");
  });
});

describe("a fenced block", () => {
  it.each(["telegram", "sms"] as const)("is its code alone on %s", (platform) => {
    expect(on(platform, BLOCK)).toBe(`Before\n\n${CODE}\n\nAfter`);
  });

  it.each(["whatsapp", "slack"] as const)("loses only its language on %s", (platform) => {
    expect(on(platform, BLOCK)).toBe(`Before\n\n\`\`\`\n${CODE}\n\`\`\`\n\nAfter`);
  });

  it("is its code when it was never closed, or holds none", () => {
    expect(on("telegram", "```\ncode")).toBe("code");
    expect(on("telegram", "a\n```\n```\nb")).toBe("a\nb");
  });

  it("follows toDialect too", () => {
    expect(toDialect(LINK, "line")).toBe("Opened PR #10 (https://github.com/o/r/pull/10).");
  });
});
