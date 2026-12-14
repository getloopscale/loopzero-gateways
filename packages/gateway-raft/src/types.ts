import type { DeliveryLedger } from "loopzero-gateway";
/**
 * Options and process seam of `RaftAdapter`.
 *
 * @public
 */

import type { Readable, Writable } from "node:stream";

/** The part of a child process the adapter uses. */
export interface RaftChild {
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly stdin: Writable;
  on(event: "spawn", listener: () => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  on(event: "close", listener: (code: number | null) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

/**
 * Starts a process; the adapter's only seam to the Raft CLI. `env` is the whole environment the
 * child runs with: the parent's, plus `RAFT_CHANNEL_TOKEN` for the bridge.
 *
 * @public
 */
export type RaftSpawn = (
  command: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv },
) => RaftChild;

/** Options for `RaftAdapter`. No secret: the Raft CLI holds its own login. @public */
export interface RaftAdapterOptions {
  /**
   * The Raft CLI profile slug the agent is signed in as, passed as `--profile` to every command.
   * Absent, the CLI reads `RAFT_PROFILE` from the environment it inherits. A slug is letters,
   * digits, `.`, `_` and `-`; anything else is refused at construction.
   */
  readonly profile?: string;
  /**
   * The Raft agent id the bridge must be signed in as (`--expected-agent`). When the profile
   * belongs to another agent, the bridge sends nothing.
   */
  readonly expectedAgentId?: string;
  /** The Raft CLI, `raft` on the PATH by default. */
  readonly command?: string;
  /** Milliseconds one `raft message send` may take. Default 30000. */
  readonly replyTimeoutMs?: number;
  /**
   * Milliseconds between two sends of one reply when Raft held the first as `syncing_hold`.
   * Default 2000; a reply is tried three times in all.
   */
  readonly holdRetryDelayMs?: number;
  /** Test seam; defaults to `node:child_process` `spawn`. */
  readonly spawn?: RaftSpawn;
  /** Clock for wake timestamps and the 24-hour replay window; test seam. Default `Date.now`. */
  readonly now?: () => number;
  /**
   * Where wake ids are claimed for the 24-hour replay window. Default: a ledger in this process,
   * which a restart forgets. Pass a durable one so a wake Raft retries after a restart is
   * acknowledged as a duplicate and not handled again.
   */
  readonly wakes?: DeliveryLedger;
}
