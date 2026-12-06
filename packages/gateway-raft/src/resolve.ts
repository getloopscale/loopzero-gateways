/**
 * `raft message resolve <id>`: the message a wake points at, read with the agent's own login.
 *
 * A wake from `raft agent bridge` names the pending message (`messageId`) and carries nothing of
 * it. Resolving that id asks the Raft server for the message, so its text, its author and the
 * conversation it is in come from Raft, not from the wake. The CLI prints one header line per
 * message, `[target=<t> msg=<8 hex> time=<UTC> type=<kind> ...] @<author> (<zone>): <body>`; the
 * grammar is the CLI's own `RAFT_MESSAGE_HEADER_RE` (`@botiverse/raft` 1.53.0, read 2026-12-06).
 * A long body prints a page at a time and ends with `Message continues. Rest: ... --from <n>`.
 * Printing the message marks it read for the agent, which is also what keeps a reply from being
 * held as stale.
 */

import type { RaftChild, RaftSpawn } from "./types.js";

/** A message as `raft message resolve` printed it. */
export interface ResolvedMessage {
  /** The conversation it is in, as `raft message send --target` takes it. */
  readonly target: string;
  /** `human`, `agent`, `system` or `third_party_app`. */
  readonly authorType: string;
  /** The author's Raft handle, without the `@`. */
  readonly author: string;
  /** The body, without the header and without a continuation line. */
  readonly text: string;
}

const HEADER =
  /^\[target=(\S+) msg=[0-9a-f]{8} time=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}Z type=(human|agent|system|third_party_app)(?: [^\]\n]*)?\] @(\S+?)(?: \([^)\n]*\))?: /;
const CONTINUATION = /^Message continues\..*--from (\d+)/m;

/** The page number the next `--from` read starts at, or `undefined` when the body is complete. */
export function continuationOf(output: string): number | undefined {
  const match = CONTINUATION.exec(output);
  return match === null ? undefined : Number(match[1]);
}

/** The body of one page: everything but a continuation line, with the trailing newline gone. */
function bodyOf(rest: string): string {
  return rest
    .split("\n")
    .filter((line) => !line.startsWith("Message continues."))
    .join("\n")
    .trimEnd();
}

/** The message in what `raft message resolve` printed, or `undefined` when it printed none. */
export function parseResolvedMessage(output: string): ResolvedMessage | undefined {
  const match = HEADER.exec(output);
  if (match === null) return undefined;
  const [header, target, authorType, author] = match as unknown as [string, string, string, string];
  return { target, authorType, author, text: bodyOf(output.slice(header.length)) };
}

/** The most pages one message is read in; a longer body is cut there. */
const MAX_PAGES = 20;
/** The most stdout kept from one run. */
const MAX_OUTPUT_CHARS = 256 * 1024;

/** Run the CLI once and answer its stdout when it exits 0 in time, `undefined` otherwise. */
function runOnce(params: {
  readonly spawn: RaftSpawn;
  readonly command: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
  readonly log: (line: string) => void;
}): Promise<string | undefined> {
  return new Promise((resolve) => {
    let child: RaftChild | undefined;
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (value: string | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child?.kill("SIGTERM");
      params.log(`raft message resolve took longer than ${params.timeoutMs} ms`);
      finish(undefined);
    }, params.timeoutMs);
    try {
      child = params.spawn(params.command, params.args, { env: process.env });
    } catch (err) {
      params.log(
        `raft message resolve failed to start: ${err instanceof Error ? err.message : String(err)}`,
      );
      finish(undefined);
      return;
    }
    child.on("error", (err) => {
      params.log(`raft message resolve failed: ${err.message}`);
      finish(undefined);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_OUTPUT_CHARS) stdout += chunk;
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 2000) stderr += chunk;
    });
    child.on("close", (code) => {
      if (code === 0) {
        finish(stdout);
        return;
      }
      params.log(
        `raft message resolve exited with ${String(code)}: ${(stderr.trim() || stdout.trim()).slice(0, 300)}`,
      );
      finish(undefined);
    });
    child.stdin.end();
  });
}

/**
 * The message `messageId` names, read page by page, or `undefined` when the CLI fails or prints
 * no message (the caller then falls back to the content-free wake text).
 */
export async function resolveMessage(params: {
  readonly spawn: RaftSpawn;
  readonly command: string;
  readonly profileArgs: readonly string[];
  readonly messageId: string;
  readonly timeoutMs: number;
  readonly log: (line: string) => void;
}): Promise<ResolvedMessage | undefined> {
  const base = [...params.profileArgs, "message", "resolve", params.messageId];
  const first = await runOnce({ ...params, args: base });
  const message = first === undefined ? undefined : parseResolvedMessage(first);
  if (first === undefined || message === undefined) return undefined;
  const parts = [message.text];
  let next = continuationOf(first);
  for (let page = 1; next !== undefined && page < MAX_PAGES; page += 1) {
    const more = await runOnce({ ...params, args: [...base, "--from", String(next)] });
    if (more === undefined) break;
    // A later page may repeat the header; only its body is kept.
    const parsed = parseResolvedMessage(more);
    parts.push(parsed === undefined ? bodyOf(more) : parsed.text);
    next = continuationOf(more);
  }
  return { ...message, text: parts.join("") };
}
