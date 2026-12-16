import { describe, expect, it } from "vitest";
import { LineAdapter } from "../src/adapter.js";
import type { LineWebhookEvent } from "../src/types.js";

function message(source: LineWebhookEvent["source"], replyToken: string): LineWebhookEvent {
  return { type: "message", source, replyToken, message: { type: "text", id: "m", text: "hi" } };
}

describe("reply tokens of one person in two chats", () => {
  it("answer each chat with its own token", async () => {
    const sent: string[] = [];
    const adapter = new LineAdapter({
      channelSecret: "s",
      channelAccessToken: "t",
      __clientFactory: () => ({
        getBotInfo: async () => ({}),
        replyMessage: async (token: string) => void sent.push(`reply ${token}`),
        pushMessage: async (to: string) => void sent.push(`push ${to}`),
      }),
    });
    await adapter.connect();
    adapter.onInbound(async () => {});
    await adapter.dispatchWebhookBody({
      events: [
        message({ type: "user", userId: "U1" }, "dm-token"),
        message({ type: "group", groupId: "G1", userId: "U1" }, "group-token"),
        message({ type: "room", roomId: "R1", userId: "U1" }, "room-token"),
      ],
    });

    await adapter.sendMessage({ channel: { id: "U1", type: "dm" }, text: "private" });
    await adapter.sendMessage({ channel: { id: "G1", type: "group" }, text: "to the group" });
    await adapter.sendMessage({ channel: { id: "R1", type: "group" }, text: "to the room" });

    expect(sent).toEqual(["reply dm-token", "reply group-token", "reply room-token"]);
  });
});
