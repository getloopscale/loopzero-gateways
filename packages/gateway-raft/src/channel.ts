/**
 * `raftChannel` — the Raft channel described as data, with an environment variable bound to each
 * option so `configFromEnv` can read it.
 *
 * Typed locally on purpose, like `telegramChannel`. `create` validates every value before the
 * constructor runs and starts no process (the CLI starts in `connect()`). The function-valued
 * options `spawn` and `now` are not configurable from the environment.
 */

import { type ChannelConfigField, channelConfigReaders } from "loopzero-gateway";

import { RaftAdapter } from "./adapter.js";
import type { RaftAdapterOptions } from "./types.js";

type Config = Readonly<Record<string, unknown>>;

const { invalid, isAbsent, readString } = channelConfigReaders("gateway-raft");

/** A number or digit string; a digit string past ~308 digits is Infinity and is rejected. */
function readNumber(config: Config, key: string): number | undefined {
  const raw = config[key];
  if (isAbsent(raw)) return undefined;
  const value = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw invalid(key, "a number or a string of digits");
}

const CONFIG: ReadonlyArray<ChannelConfigField> = [
  {
    key: "command",
    required: false,
    secret: false,
    env: "RAFT_COMMAND",
    description: "The Raft CLI; default `raft` on PATH.",
  },
  {
    key: "profile",
    required: false,
    secret: false,
    env: "RAFT_PROFILE",
    description:
      "The Raft CLI profile slug the agent is signed in as; absent, the CLI reads RAFT_PROFILE itself.",
  },
  {
    key: "expectedAgentId",
    required: false,
    secret: false,
    env: "RAFT_EXPECTED_AGENT_ID",
    description: "The Raft agent id the bridge must be signed in as (`--expected-agent`).",
  },
  {
    key: "replyTimeoutMs",
    required: false,
    secret: false,
    env: "RAFT_REPLY_TIMEOUT_MS",
    description: "Milliseconds one `raft message send` may take; default 30000.",
  },
];

/**
 * The Raft channel: the Raft CLI's agent bridge runs as a child process and calls a loopback
 * endpoint the adapter opens itself, so it needs no webhook route.
 *
 * @public
 */
export const raftChannel = {
  platform: "raft" as const,
  transport: "socket" as const,
  // `sender.id` is the author Raft reports for the message a wake names, or this agent's own
  // profile when the wake names none or its message cannot be read. The fallback is the same for
  // every person, and nothing here was checked as an owner check would need, so it stays
  // unauthenticated.
  senderIdentity: {
    unauthenticated:
      "the sender id of a Raft wake: the author Raft reports for its message, or this agent's own profile",
  },
  config: CONFIG,
  create(config: Config): RaftAdapter {
    const command = readString(config, "command");
    const profile = readString(config, "profile");
    const expectedAgentId = readString(config, "expectedAgentId");
    const replyTimeoutMs = readNumber(config, "replyTimeoutMs");
    const options: RaftAdapterOptions = {
      ...(command === undefined ? {} : { command }),
      ...(profile === undefined ? {} : { profile }),
      ...(expectedAgentId === undefined ? {} : { expectedAgentId }),
      ...(replyTimeoutMs === undefined ? {} : { replyTimeoutMs }),
    };
    return new RaftAdapter(options);
  },
};
