/**
 * `raft message send --target <target> --json`, with the text on stdin.
 *
 * Raft documents the command, its `--target` forms and the text on stdin
 * (https://docs.raft.build agent manual "Message", read 2026-12-01). It documents `--json` only by
 * the fields it adds (`deliveredToAgents`, `notStartedAgents`, `messageCard`) and that a send can
 * come back held, `state: "held"`, when newer messages arrived in the conversation while the agent
 * was composing. The rest of the JSON answer, including where the new message's id is, is not
 * documented, so it is read defensively: a non-JSON answer with exit code 0 is a send with no id.
 */

import type { SendResult } from "loopzero-gateway";

import type { RaftChild, RaftSpawn } from "./types.js";

/** The longest stderr kept for an error message. */
const MAX_STDERR_CHARS = 2000;

/** The longest JSON answer read from stdout; a longer one is taken as a send with no id. */
const MAX_STDOUT_CHARS = 64 * 1024;

function failed(code: string, message: string): SendResult {
  return { ok: false, error: { code, message } };
}

function append(buffer: string, chunk: string, max: number): string {
  return buffer.length >= max ? buffer : (buffer + chunk).slice(0, max);
}

/** The message id in a JSON answer, under the names a Raft message carries one, or `undefined`. */
function messageIdOf(answer: Record<string, unknown>): string | undefined {
  for (const key of ["messageId", "id", "msgId"]) {
    const value = answer[key];
    if (typeof value === "string" && value !== "") return value;
  }
  const message = answer.message;
  if (typeof message === "object" && message !== null) {
    const id = (message as Record<string, unknown>).id;
    if (typeof id === "string" && id !== "") return id;
  }
  return undefined;
}

/** What a send that exited 0 printed, as a result. */
export function sendOutcome(stdout: string): SendResult {
  let answer: unknown;
  try {
    answer = JSON.parse(stdout);
  } catch {
    return { ok: true, messageId: "" };
  }
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    return { ok: true, messageId: "" };
  }
  const fields = answer as Record<string, unknown>;
  if (fields.state === "held") {
    return heldResult();
  }
  return { ok: true, messageId: messageIdOf(fields) ?? "" };
}

/**
 * The hold decision in what a send that exited non-zero printed on stderr, or `undefined` when it
 * was not a hold. With `--json`, `@botiverse/raft` 1.53.0 answers a held send with exit 1 and
 * `{"ok":false,"error":{"code":"SEND_HELD_AS_DRAFT",...},"details":{"held":{"decision":...}}}`
 * (recorded 2026-12-06). Nothing was delivered.
 */
export function heldDecisionOf(stderr: string): string | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(stderr.trim());
  } catch {
    return undefined;
  }
  if (typeof answer !== "object" || answer === null) return undefined;
  const { error, details } = answer as {
    error?: { code?: unknown };
    details?: { held?: { decision?: unknown } };
  };
  if (error?.code !== "SEND_HELD_AS_DRAFT") return undefined;
  const decision = details?.held?.decision;
  return typeof decision === "string" ? decision : "";
}

/** A held send, worded the same whichever way the CLI reported it. */
function heldResult(decision?: string): SendResult {
  return failed(
    "raft_send_held",
    `Raft held the message${decision === undefined || decision === "" ? "" : ` (${decision})`}: newer messages arrived in the conversation; read them, then send again`,
  );
}

/** One send's result, and whether Raft held it only while it syncs the conversation. */
export interface SendAttempt {
  readonly result: SendResult;
  readonly syncingHold: boolean;
}

/**
 * Run the send and answer its result; never throws. Exit 0 is read by {@link sendOutcome}; any
 * other exit, a failed spawn or a broken stdin is `raft_send_failed` with the CLI's stderr; no exit
 * within `timeoutMs` kills the child and answers `timeout`.
 */
export function runMessageSend(params: {
  readonly spawn: RaftSpawn;
  readonly command: string;
  readonly args: readonly string[];
  readonly text: string;
  readonly timeoutMs: number;
}): Promise<SendAttempt> {
  return new Promise<SendAttempt>((resolveAttempt) => {
    const resolve = (result: SendResult, syncingHold = false): void =>
      resolveAttempt({ result, syncingHold });
    let child: RaftChild | undefined;
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (result: SendResult, syncingHold = false): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result, syncingHold);
    };
    const timer = setTimeout(() => {
      child?.kill("SIGTERM");
      finish(failed("timeout", `raft message send took longer than ${params.timeoutMs} ms`));
    }, params.timeoutMs);
    try {
      child = params.spawn(params.command, params.args, { env: process.env });
    } catch (err) {
      finish(failed("raft_send_failed", err instanceof Error ? err.message : String(err)));
      return;
    }
    child.on("error", (err) => finish(failed("raft_send_failed", err.message)));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = append(stdout, chunk, MAX_STDOUT_CHARS);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = append(stderr, chunk, MAX_STDERR_CHARS);
    });
    child.on("close", (code) => {
      if (code === 0) {
        finish(sendOutcome(stdout.trim()));
        return;
      }
      const decision = heldDecisionOf(stderr);
      if (decision !== undefined) {
        finish(heldResult(decision), decision === "syncing_hold");
        return;
      }
      const why = (stderr.trim() || stdout.trim()).slice(0, 500);
      finish(
        failed(
          "raft_send_failed",
          `raft message send exited with ${String(code)}${why === "" ? "" : `: ${why}`}`,
        ),
      );
    });
    child.stdin.on("error", (err) => finish(failed("raft_send_failed", err.message)));
    child.stdin.end(params.text);
  });
}
