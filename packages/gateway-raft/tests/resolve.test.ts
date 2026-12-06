/**
 * What `raft message resolve <id>` prints, read into the message a wake points at.
 *
 * The first sample is the CLI's output for a real direct message, recorded on 2026-12-06 with
 * `@botiverse/raft` 1.53.0; the header grammar is the CLI's own `RAFT_MESSAGE_HEADER_RE`.
 */

import { describe, expect, it } from "vitest";

import { continuationOf, parseResolvedMessage } from "../src/resolve.js";

const RECORDED =
  "[target=dm:@paulo-henrique-vieira-nascimento msg=e06cc34e time=2026-12-06 17:38:16Z type=human] @paulo-henrique-vieira-nascimento (America/Sao_Paulo): probe: what does the wake carry? code lcprobe1\n";

describe("parseResolvedMessage", () => {
  it("reads the conversation, the author, the author kind and the text of a resolved direct message", () => {
    expect(parseResolvedMessage(RECORDED)).toEqual({
      target: "dm:@paulo-henrique-vieira-nascimento",
      authorType: "human",
      author: "paulo-henrique-vieira-nascimento",
      text: "probe: what does the wake carry? code lcprobe1",
    });
  });

  it("keeps a body that runs over several lines, and a thread target with extra header fields", () => {
    const output =
      "[target=#general:0a1b2c3d msg=12ab34cd time=2026-12-06 18:00:00Z type=agent reply=0a1b2c3d] @helper: first line\nsecond line\n";
    expect(parseResolvedMessage(output)).toEqual({
      target: "#general:0a1b2c3d",
      authorType: "agent",
      author: "helper",
      text: "first line\nsecond line",
    });
  });

  it("drops the continuation line from the body", () => {
    const output =
      "[target=dm:@ana msg=12ab34cd time=2026-12-06 18:00:00Z type=human] @ana: part one\nMessage continues. Rest: raft message resolve 12ab34cd --from 2\n";
    expect(parseResolvedMessage(output)?.text).toBe("part one");
    expect(continuationOf(output)).toBe(2);
  });

  it("answers undefined for output that is not a resolved message", () => {
    expect(parseResolvedMessage("")).toBeUndefined();
    expect(parseResolvedMessage("Error: not found\n")).toBeUndefined();
    expect(continuationOf(RECORDED)).toBeUndefined();
  });
});
