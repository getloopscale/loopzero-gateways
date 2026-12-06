/** `splitFirstChunk` — the first cut `chunkText` would make, for text that arrives in pieces. */

import { describe, expect, it } from "vitest";

import { type ChunkTextOptions, chunkText, splitFirstChunk } from "../../src/text/chunk.js";

const options: ChunkTextOptions = {
  limit: 40,
  boundaries: ["\n\n", "\n", " "],
  lastResort: "last-boundary",
  stripLeading: /^\s+/,
};

describe("splitFirstChunk", () => {
  it("returns undefined for text that fits the limit", () => {
    expect(splitFirstChunk("x".repeat(40), options)).toBeUndefined();
  });

  it("cuts the same first chunk chunkText returns", () => {
    const text = "First paragraph is here.\n\nSecond paragraph follows it and goes on.";

    const step = splitFirstChunk(text, options);

    expect(step?.chunk).toBe(chunkText(text, options)[0]);
    expect(step?.remaining).toBe("Second paragraph follows it and goes on.");
  });

  it("closes a fence it cuts through and reopens it at the start of the rest", () => {
    const text = `\`\`\`ts\n${"const a = 1;\n".repeat(6)}\`\`\``;

    const step = splitFirstChunk(text, options);

    expect(step?.chunk.endsWith("\n```")).toBe(true);
    expect(step?.remaining.startsWith("```ts\n")).toBe(true);
    expect([step?.chunk, ...chunkText(step?.remaining ?? "", options)]).toEqual(
      chunkText(text, options),
    );
  });

  it("refuses a limit that is not a positive integer", () => {
    expect(() => splitFirstChunk("text", { limit: 0 })).toThrow(
      "splitFirstChunk: limit must be a positive integer, received 0",
    );
  });
});
