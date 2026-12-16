import { expect, it } from "vitest";

import { TelegramAdapter } from "../src/adapter.js";

const from = { id: 7, is_bot: false, first_name: "U" };
const chat = { id: 5, type: "private", first_name: "U" };

it("handlers registered through getBot() come before the adapter's", async () => {
  const adapter = new TelegramAdapter({ token: "1:t" });
  const bot = adapter.getBot();
  bot.botInfo = { id: 42, is_bot: true, first_name: "B", username: "b" } as never;
  const calls: string[] = [];
  adapter.onInbound(async (event) => void calls.push(`inbound ${event.text}`));
  adapter.onButtonPress(async (press) => void calls.push(`press ${press.data}`));
  bot.command("ping", () => void calls.push("ping"));
  bot.callbackQuery("mine", () => void calls.push("mine"));
  bot.on("message", (_ctx, next) => {
    calls.push("seen");
    return next();
  });

  let id = 0;
  const say = (text: string) => {
    const entities = text.startsWith("/")
      ? [{ type: "bot_command", offset: 0, length: text.length }]
      : [];
    id += 1;
    const message = { message_id: id, date: 1, chat, from, text, entities };
    return bot.handleUpdate({ update_id: id, message } as never);
  };
  const press = (data: string) => {
    id += 1;
    const message = { message_id: 1, date: 1, chat, from, text: "menu" };
    const callback_query = { id: String(id), from, chat_instance: "c", data, message };
    return bot.handleUpdate({ update_id: id, callback_query } as never);
  };
  await say("/ping");
  await say("hello");
  await press("mine");
  await press("other");

  expect(calls).toEqual(["ping", "seen", "inbound hello", "mine", "press other"]);
});
