import { afterEach, describe, expect, it, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";

afterEach(() => vi.restoreAllMocks());

describe("an answer that quotes a message", () => {
  it("quotes it on the first part only", async () => {
    const adapter = new TelegramAdapter({ token: "fake:token" });
    const send = vi
      .spyOn(adapter.getBot().api, "sendMessage")
      .mockResolvedValue({ message_id: 1 } as never);

    await adapter.sendMessage({
      channel: { id: "100", type: "dm" },
      text: "A sentence of the answer. ".repeat(400),
      replyTo: "9",
    });

    const quotes = send.mock.calls.map((call) => call[2]?.reply_parameters);
    expect(quotes.length).toBeGreaterThan(1);
    expect(quotes).toEqual([{ message_id: 9 }, ...quotes.slice(1).map(() => undefined)]);
  });
});
