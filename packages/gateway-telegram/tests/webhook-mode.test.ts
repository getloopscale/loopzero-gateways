import { describe, expect, it, vi } from "vitest";
import { TelegramAdapter } from "../src/adapter.js";
import { parseInbound } from "../src/parse-inbound.js";

function make(inbound?: "polling" | "webhook") {
  const adapter = new TelegramAdapter({ token: "fake:token", ...(inbound ? { inbound } : {}) });
  const bot = adapter.getBot();
  const init = vi.spyOn(bot, "init").mockResolvedValue(undefined);
  const start = vi.spyOn(bot, "start").mockResolvedValue(undefined);
  const stop = vi.spyOn(bot, "stop").mockResolvedValue(undefined);
  const send = vi.spyOn(bot.api, "sendMessage").mockResolvedValue({ message_id: 7 } as never);
  return { adapter, init, start, stop, send };
}

describe("TelegramAdapter inbound mode", () => {
  it("webhook: connects without polling and can send", async () => {
    const { adapter, init, start, send } = make("webhook");
    expect(await adapter.connect()).toBe(true);
    expect(init).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    const r = await adapter.sendMessage({ channel: { id: "1" }, text: "hi" } as never);
    expect(r.ok).toBe(true);
    expect(send).toHaveBeenCalled();
  });

  it("default: polling starts once", async () => {
    const { adapter, start } = make();
    expect(await adapter.connect()).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    await adapter.disconnect();
  });

  it("webhook: disconnect does not call bot.stop", async () => {
    const { adapter, stop } = make("webhook");
    await adapter.connect();
    await adapter.disconnect();
    expect(stop).not.toHaveBeenCalled();
  });

  it("webhook: bad token returns false", async () => {
    const { adapter, init } = make("webhook");
    init.mockRejectedValue(new Error("bad"));
    expect(await adapter.connect()).toBe(false);
  });

  it.each([
    [["1", "9"], ["1"]],
    [undefined, ["1", "2"]],
  ])("webhook: allowedUsers %j lets %j through, and never another bot", async (allowed, heard) => {
    const adapter = new TelegramAdapter({
      token: "fake:token",
      inbound: "webhook",
      ...(allowed === undefined ? {} : { allowedUsers: allowed }),
    });
    const seen: string[] = [];
    adapter.onInbound(async (event) => void seen.push(event.sender.id));

    for (const id of [1, 2, 9]) {
      const event = parseInbound({
        update_id: id,
        message: {
          message_id: id,
          date: 1,
          chat: { id: -10, type: "group", title: "T" },
          from: { id, is_bot: id === 9, first_name: "T" },
          text: "hi",
        },
      });
      if (event === null) throw new Error("not parsed");
      expect(await adapter.deliver(event)).toBe("ok");
    }

    expect(seen).toEqual(heard);
  });
});
