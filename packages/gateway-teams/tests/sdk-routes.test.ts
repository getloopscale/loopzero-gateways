import { expect, it } from "vitest";

import { TeamsAdapter } from "../src/adapter.js";

/** The part of the real `App` this drives: the SDK's own entry for an authenticated activity. */
interface SdkApp {
  on(name: string, route: () => unknown): void;
  onActivity(event: { body: object; token: object }): Promise<{ status: number; body?: unknown }>;
}

it("a route added through getApp() answers its invoke, and messages still reach onInbound", async () => {
  const adapter = new TeamsAdapter({
    clientId: "bot",
    clientSecret: "secret",
    tenantId: "tenant",
    __tokenFetcher: async () => ({ ok: true, status: 200 }),
  });
  expect(await adapter.connect()).toBe(true);
  const heard: string[] = [];
  adapter.onInbound(async (event) => {
    heard.push(event.text);
  });
  const app = adapter.getApp() as SdkApp;
  const answer = { composeExtension: { type: "message", text: "Found" } };
  app.on("message.ext.query", () => answer);
  const send = (activity: object) =>
    app.onActivity({
      body: {
        serviceUrl: "http://localhost",
        channelId: "msteams",
        conversation: { id: "chat", conversationType: "personal" },
        from: { id: "user" },
        recipient: { id: "bot" },
        ...activity,
      },
      token: {},
    });

  const query = { name: "composeExtension/query", value: { commandId: "search" } };
  expect(await send({ type: "invoke", ...query })).toMatchObject({ status: 200, body: answer });
  await send({ type: "message", id: "m1", text: "hi" });

  expect(heard).toEqual(["hi"]);
  await adapter.disconnect();
});
