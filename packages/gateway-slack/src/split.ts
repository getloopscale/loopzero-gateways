/**
 * Split a long string into ≤4000-char chunks for `chat.postMessage` (ADR D272).
 *
 * Thin wrapper over core `chunkText` (roadmap M1) — single-sources the
 * boundary-preferring chunking knowledge. Slack family: fixed 4000 window,
 * `\n\n` → `\n` → ` ` boundary preference, UTF-16 surrogate-pair guard
 * (EC-4), leading-whitespace strip on continuation. Output is byte-identical
 * to the previous hand-rolled implementation (pinned by `tests/split.test.ts`).
 *
 * @internal
 */

import { chunkText } from "loopzero-gateway";

/** The most characters one Slack message carries here; also the splitter window. */
export const SLACK_MAX_TEXT = 4000;

/** Split `text` into chunks of at most `limit` characters, `SLACK_MAX_TEXT` unless given. */
export function splitForSlack(text: string, limit: number = SLACK_MAX_TEXT): string[] {
  return chunkText(text, {
    limit,
    boundaries: ["\n\n", "\n", " "],
    lastResort: "last-boundary",
    surrogateGuard: true,
    stripLeading: /^\s+/,
    keepTableRows: true,
  });
}
