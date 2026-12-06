/**
 * Button presses: a `callback_query` update read as a `TelegramButtonPress`, handed to the app's
 * `onButtonPress` handler, and answered with `answerButtonPress`.
 *
 * Every platform call is a spy on the bot's own `api` object, so nothing reaches api.telegram.org.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";
import { parseButtonPress } from "../src/button-press.js";

const press = (over: Record<string, unknown> = {}) => ({
  update_id: 9,
  callback_query: {
    id: "4382",
    from: { id: 77, is_bot: false, first_name: "Ana", username: "ana" },
    chat_instance: "-1",
    data: "stop:42",
    message: {
      message_id: 501,
      date: 1,
      chat: { id: -100200, type: "supergroup", is_forum: true },
      message_thread_id: 9,
      is_topic_message: true,
      text: "⏳ Reading",
    },
    ...over,
  },
});

describe("parseButtonPress", () => {
  it("reads who pressed which button, on which message, in which chat and topic", () => {
    expect(parseButtonPress(press())).toEqual({
      id: "4382",
      data: "stop:42",
      from: { id: "77", username: "ana", firstName: "Ana" },
      channel: { id: "-100200", type: "group", topicId: "9" },
      messageId: "501",
    });
  });

  it("reads a press in a private chat as a dm, with no topic", () => {
    const update = press({
      message: { message_id: 3, date: 1, chat: { id: 77, type: "private" }, text: "Pick one" },
    });
    expect(parseButtonPress(update)?.channel).toEqual({ id: "77", type: "dm" });
  });

  it("leaves out the chat of a press on a message too old for Telegram to send", () => {
    const update = press({ message: undefined, inline_message_id: "AAQ" });
    const read = parseButtonPress(update);
    expect(read?.channel).toBeUndefined();
    expect(read?.messageId).toBeUndefined();
  });

  it("answers null for an update that is not a press with data", () => {
    expect(parseButtonPress({ update_id: 1, message: { message_id: 1 } })).toBeNull();
    expect(parseButtonPress(press({ data: undefined, game_short_name: "g" }))).toBeNull();
    expect(parseButtonPress("nope")).toBeNull();
  });
});

describe("TelegramAdapter button presses", () => {
  let adapter: TelegramAdapter;

  afterEach(async () => {
    await adapter.disconnect();
    vi.restoreAllMocks();
  });

  it("hands a press delivered in webhook mode to the onButtonPress handler", async () => {
    adapter = new TelegramAdapter({ token: "fake:token", inbound: "webhook" });
    const seen: string[] = [];
    adapter.onButtonPress(async (p) => void seen.push(`${p.from.id}:${p.data}`));

    const outcome = await adapter.deliverButtonPress(parseButtonPress(press())!);

    expect(outcome).toBe("ok");
    expect(seen).toEqual(["77:stop:42"]);
  });

  it("drops a press from someone outside allowedUsers, without calling the handler", async () => {
    adapter = new TelegramAdapter({ token: "fake:token", inbound: "webhook", allowedUsers: ["1"] });
    const handler = vi.fn(async () => {});
    adapter.onButtonPress(handler);

    expect(await adapter.deliverButtonPress(parseButtonPress(press())!)).toBe("ok");
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers no_handler when the app registered none", async () => {
    adapter = new TelegramAdapter({ token: "fake:token", inbound: "webhook" });
    expect(await adapter.deliverButtonPress(parseButtonPress(press())!)).toBe("no_handler");
  });

  it("answers a press with a short notice, or an alert the person has to close", async () => {
    adapter = new TelegramAdapter({ token: "fake:token" });
    const answer = vi.fn(async () => true);
    vi.spyOn(adapter.getBot().api, "answerCallbackQuery").mockImplementation(answer as never);

    expect(await adapter.answerButtonPress("4382")).toEqual({ ok: true });
    expect(await adapter.answerButtonPress("4383", { text: "Stopped", alert: true })).toEqual({
      ok: true,
    });

    expect(answer).toHaveBeenNthCalledWith(1, "4382", {});
    expect(answer).toHaveBeenNthCalledWith(2, "4383", { text: "Stopped", show_alert: true });
  });

  it("returns the platform's refusal of an answer instead of throwing", async () => {
    adapter = new TelegramAdapter({ token: "fake:token" });
    const { GrammyError } = await import("grammy");
    vi.spyOn(adapter.getBot().api, "answerCallbackQuery").mockRejectedValue(
      new GrammyError(
        "Call to 'answerCallbackQuery' failed!",
        { ok: false, error_code: 400, description: "Bad Request: query is too old" },
        "answerCallbackQuery",
        {},
      ),
    );

    const result = await adapter.answerButtonPress("4382");

    expect(result.ok).toBe(false);
    expect(result.error?.message).toContain("query is too old");
  });
});
