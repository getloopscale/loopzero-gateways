/**
 * Slack slash commands: received over Socket Mode, acknowledged, delivered as inbound commands,
 * and answered in the channel or through the command's `response_url`. `@slack/bolt` is mocked at
 * module level; the command listener the adapter registers is captured and called as Bolt would.
 */

import type { SlashCommand } from "@slack/bolt";
import { GatewayRunner, type MessageEvent } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postMessageMock = vi.fn(async (_args: Record<string, unknown>) => ({ ts: "111.222" }));
const commandRegistrationMock = vi.fn();

vi.mock("@slack/bolt", () => {
  class MockApp {
    public client = {
      auth: { test: async () => ({ user_id: "UBOT1234" }) },
      chat: { postMessage: postMessageMock },
    };
    event = vi.fn();
    command = commandRegistrationMock;
    start = async () => undefined;
    stop = async () => undefined;
  }
  return { default: { App: MockApp }, App: MockApp };
});

import { SlackAdapter } from "../src/adapter.js";
import { normalizeSlackCommand } from "../src/normalize.js";

type CommandListener = (args: { command: SlashCommand; ack: () => Promise<void> }) => Promise<void>;

function slashCommand(overrides: Partial<SlashCommand> = {}): SlashCommand {
  return {
    token: "verification-token",
    command: "/ask",
    text: "what time is it",
    response_url: "https://hooks.slack.com/commands/T1/123/abc",
    trigger_id: "13345224609.738474920.8088930838d88f008e0",
    user_id: "U2147483697",
    user_name: "steve",
    team_id: "T0001",
    team_domain: "example",
    channel_id: "C2147483705",
    channel_name: "general",
    api_app_id: "A123456",
    ...overrides,
  };
}

async function connectedWithCommands(): Promise<{
  adapter: SlackAdapter;
  listener: CommandListener;
}> {
  const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x", slashCommands: true });
  expect(await adapter.connect()).toBe(true);
  const listener = commandRegistrationMock.mock.calls[0]?.[1] as CommandListener;
  return { adapter, listener };
}

beforeEach(() => {
  postMessageMock.mockReset().mockImplementation(async () => ({ ts: "111.222" }));
  commandRegistrationMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SlackAdapter slash commands", () => {
  it("registers no command listener when slashCommands is not set", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });

    await adapter.connect();

    expect(commandRegistrationMock).not.toHaveBeenCalled();
  });

  it("registers one listener that matches every command when slashCommands is true", async () => {
    await connectedWithCommands();

    expect(commandRegistrationMock).toHaveBeenCalledTimes(1);
    const pattern = commandRegistrationMock.mock.calls[0]?.[0] as RegExp;
    expect(pattern.test("/ask")).toBe(true);
    expect(pattern.test("/anything-else")).toBe(true);
  });

  it("acknowledges the command before the handler runs", async () => {
    const { adapter, listener } = await connectedWithCommands();
    const order: string[] = [];
    adapter.onInbound(async () => void order.push("handler"));

    await listener({ command: slashCommand(), ack: async () => void order.push("ack") });

    expect(order).toEqual(["ack", "handler"]);
  });

  it("delivers the command as an event whose text is the command and its argument", async () => {
    const { adapter, listener } = await connectedWithCommands();
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (event) => void seen.push(event));

    await listener({ command: slashCommand(), ack: async () => undefined });

    const event = seen[0];
    expect(event?.text).toBe("/ask what time is it");
    expect(event?.channel).toEqual({ id: "C2147483705", type: "group" });
    expect(event?.sender).toEqual({ id: "U2147483697" });
    expect(event?.addressed).toBe(true);
    expect(event?.platform === "slack" ? event.slack.command : undefined).toEqual({
      name: "/ask",
      text: "what time is it",
      responseUrl: "https://hooks.slack.com/commands/T1/123/abc",
      triggerId: "13345224609.738474920.8088930838d88f008e0",
    });
  });

  it("contains a handler's throw and keeps acknowledging the next command", async () => {
    const { adapter, listener } = await connectedWithCommands();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    adapter.onInbound(async () => {
      throw new Error("handler bug");
    });
    const ack = vi.fn(async () => undefined);

    await listener({ command: slashCommand(), ack });
    await listener({ command: slashCommand(), ack });

    expect(ack).toHaveBeenCalledTimes(2);
    expect(String(stderr.mock.calls[0]?.[0])).toContain("handler threw: handler bug");
  });

  it("dispatches to runner.command and answers in the channel through ctx.reply", async () => {
    const { adapter, listener } = await connectedWithCommands();
    const handled: string[] = [];
    const runner = new GatewayRunner({
      adapters: [adapter],
      handler: async () => void handled.push("default"),
    });
    runner.command("ask", async (event, ctx) => {
      handled.push(event.text);
      await ctx.reply("It is noon.");
    });
    await runner.start();

    await listener({ command: slashCommand(), ack: async () => undefined });
    await runner.stop();

    expect(handled).toEqual(["/ask what time is it"]);
    expect(postMessageMock).toHaveBeenCalledWith({ channel: "C2147483705", text: "It is noon." });
  });

  it("passes the mention gate on deliver() for a command in a public channel", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    await adapter.connect();
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (event) => void seen.push(event));

    const outcome = await adapter.deliver(normalizeSlackCommand(slashCommand(), 0));

    expect(outcome).toBe("ok");
    expect(seen).toHaveLength(1);
  });
});

describe("normalizeSlackCommand", () => {
  it("reads a channel id starting with D as a direct message, with no addressed flag", () => {
    const event = normalizeSlackCommand(slashCommand({ channel_id: "D024BE91L", text: "" }), 5);

    expect(event.channel).toEqual({ id: "D024BE91L", type: "dm" });
    expect(event.text).toBe("/ask");
    expect("addressed" in event).toBe(false);
    expect(event.receivedAt).toBe(5);
  });

  it("refuses a payload with no trigger id", () => {
    expect(() => normalizeSlackCommand(slashCommand({ trigger_id: "" }), 0)).toThrow(
      "slack slash command payload has no trigger_id",
    );
  });
});

describe("SlackAdapter.respondToCommand", () => {
  const event = normalizeSlackCommand(slashCommand(), 0);

  it("posts an ephemeral response to the command's response_url by default", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));

    const result = await adapter.respondToCommand(event, "It is noon.");

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("https://hooks.slack.com/commands/T1/123/abc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "It is noon.", response_type: "ephemeral" }),
    });
  });

  it("posts an in_channel response when asked", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));

    await adapter.respondToCommand(event, "Everyone: noon.", { responseType: "in_channel" });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.response_type).toBe("in_channel");
  });

  it("maps Slack's expired_url refusal to a SendResult error with the body as platform code", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("expired_url", { status: 404 }));

    const result = await adapter.respondToCommand(event, "late");

    expect(result.ok).toBe(false);
    expect(result.error?.platformCode).toBe("expired_url");
    expect(result.error?.message).toContain("expired_url");
  });

  it("answers network_error when the request gets no answer", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNRESET"));

    const result = await adapter.respondToCommand(event, "hello");

    expect(result.error).toEqual({
      code: "network_error",
      message: "slash command response failed: ECONNRESET",
    });
  });

  it("refuses an event that is not a slash command with no request", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const message = { ...event, slack: { ...event.slack, command: undefined } };

    const result = await adapter.respondToCommand(message, "hello");

    expect(result.error?.code).toBe("not_a_command");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a response_url outside hooks.slack.com with no request", async () => {
    const adapter = new SlackAdapter({ botToken: "xoxb-x", appToken: "xapp-x" });
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const forged = normalizeSlackCommand(
      slashCommand({ response_url: "https://attacker.example/hook" }),
      0,
    );

    const result = await adapter.respondToCommand(forged, "hello");

    expect(result.error?.code).toBe("invalid_response_url");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
