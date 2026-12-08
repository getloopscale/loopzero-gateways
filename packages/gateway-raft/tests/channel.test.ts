/**
 * `raftChannel` — the Raft channel described as data, bound to environment variables.
 */

import {
  configFromEnv,
  createChannels,
  GatewayConfigurationError,
  isAuthenticatedSender,
} from "loopzero-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RaftAdapter } from "../src/adapter.js";
import { raftChannel } from "../src/channel.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ENV = {
  APP_RAFT_COMMAND: "/opt/raft",
  APP_RAFT_PROFILE: "support-agent",
  APP_RAFT_EXPECTED_AGENT_ID: "agt_42",
  APP_RAFT_REPLY_TIMEOUT_MS: "5000",
};

describe("raftChannel", () => {
  it("declares an unauthenticated sender, since a wake names this agent and not its author", () => {
    expect(isAuthenticatedSender(raftChannel)).toBe(false);
    expect(raftChannel.senderIdentity).toEqual({
      unauthenticated:
        "the sender id of a Raft wake: the author Raft reports for its message, or this agent's own profile",
    });
  });

  it("declares a socket transport and env names", () => {
    expect(raftChannel.platform).toBe("raft");
    expect(raftChannel.transport).toBe("socket");
    expect(raftChannel.config.map((f) => f.env)).toContain("RAFT_COMMAND");
  });

  it("builds the adapter from configFromEnv", () => {
    const { config, missing } = configFromEnv(raftChannel, ENV, "APP_");
    expect(missing).toEqual([]);
    const result = createChannels([{ descriptor: raftChannel, config }]);
    expect(result.rejected).toEqual([]);
    expect(result.adapters[0]).toBeInstanceOf(RaftAdapter);
  });

  it("binds the profile to RAFT_PROFILE and the expected agent to RAFT_EXPECTED_AGENT_ID", () => {
    const envByKey = Object.fromEntries(raftChannel.config.map((f) => [f.key, f.env]));
    expect(envByKey.profile).toBe("RAFT_PROFILE");
    expect(envByKey.expectedAgentId).toBe("RAFT_EXPECTED_AGENT_ID");
    expect(envByKey).not.toHaveProperty("wakeArgs");
  });

  it("refuses a profile that is not a Raft profile slug, naming the key", () => {
    const create = () => raftChannel.create({ profile: "two words" });
    expect(create).toThrow(GatewayConfigurationError);
    expect(create).toThrow("profile");
  });

  it("has no required variable, so an empty environment builds", () => {
    const { config, missing } = configFromEnv(raftChannel, {}, "APP_");
    expect(missing).toEqual([]);
    expect(createChannels([{ descriptor: raftChannel, config }]).adapters).toHaveLength(1);
  });

  it("collects no secrets: no field is secret", () => {
    expect(raftChannel.config.filter((f) => f.secret)).toEqual([]);
    expect(configFromEnv(raftChannel, ENV, "APP_").secrets).toEqual([]);
  });

  it("rejects wrongly typed values naming the key", () => {
    for (const [key, value] of [
      ["command", 1],
      ["profile", 5],
      ["expectedAgentId", true],
      ["replyTimeoutMs", "slow"],
    ] as const) {
      const create = () => raftChannel.create({ [key]: value });
      expect(create).toThrow(GatewayConfigurationError);
      expect(create).toThrow(expect.objectContaining({ code: "invalid_config" }));
      expect(create).toThrow(key);
    }
  });

  it("rejects a digit string too long to be a finite number", () => {
    const create = () => raftChannel.create({ replyTimeoutMs: "9".repeat(400) });
    expect(create).toThrow(GatewayConfigurationError);
    expect(create).toThrow(expect.objectContaining({ code: "invalid_config" }));
    expect(create).toThrow("replyTimeoutMs");
  });

  it("treats null as absent for an optional value, like the shared readers", () => {
    for (const key of ["command", "profile", "expectedAgentId", "replyTimeoutMs"]) {
      expect(() => raftChannel.create({ [key]: null })).not.toThrow();
    }
  });
});
