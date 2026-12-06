/**
 * Installing a Slack app in a workspace: the link that starts Slack's OAuth v2 flow, and the
 * exchange of the code Slack returns for the workspace's bot token.
 */

import { describe, expect, it, vi } from "vitest";

import { exchangeSlackOAuthCode, SlackOAuthError, slackInstallUrl } from "../src/oauth.js";

describe("the install link", () => {
  it("asks for the bot scopes, returns to the app's URL and carries the state", () => {
    const url = new URL(
      slackInstallUrl({
        clientId: "123.456",
        scopes: ["chat:write", "chat:write.customize", "reactions:write"],
        redirectUri: "https://app.example.com/slack/oauth",
        state: "s-abc",
      }),
    );

    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "123.456",
      scope: "chat:write,chat:write.customize,reactions:write",
      redirect_uri: "https://app.example.com/slack/oauth",
      state: "s-abc",
    });
  });
});

describe("exchanging the code", () => {
  it("returns the workspace, its bot token and the bot's user id", async () => {
    const access = vi.fn(async () => ({
      ok: true,
      access_token: "xoxb-workspace",
      bot_user_id: "UBOT",
      app_id: "A1",
      scope: "chat:write,reactions:write",
      team: { id: "T1", name: "Acme" },
    }));

    const installation = await exchangeSlackOAuthCode({
      clientId: "123.456",
      clientSecret: "fixture-secret",
      code: "c-1",
      redirectUri: "https://app.example.com/slack/oauth",
      client: { oauth: { v2: { access } } },
    });

    expect(access).toHaveBeenCalledWith({
      client_id: "123.456",
      client_secret: "fixture-secret",
      code: "c-1",
      redirect_uri: "https://app.example.com/slack/oauth",
    });
    expect(installation).toEqual({
      teamId: "T1",
      teamName: "Acme",
      botToken: "xoxb-workspace",
      botUserId: "UBOT",
      appId: "A1",
      scopes: ["chat:write", "reactions:write"],
    });
  });

  it("fails with Slack's code when the exchange is refused, and never echoes the secret", async () => {
    const access = vi.fn(async () => {
      throw Object.assign(new Error("An API error occurred: invalid_code"), {
        data: { error: "invalid_code" },
      });
    });

    const failure = exchangeSlackOAuthCode({
      clientId: "123.456",
      clientSecret: "fixture-secret",
      code: "used",
      redirectUri: "https://app.example.com/slack/oauth",
      client: { oauth: { v2: { access } } },
    });

    await expect(failure).rejects.toBeInstanceOf(SlackOAuthError);
    await expect(failure).rejects.toMatchObject({ code: "invalid_code" });
    await expect(failure).rejects.not.toThrow(/fixture-secret/);
  });

  it("fails clearly when Slack answers without a bot token", async () => {
    const access = vi.fn(async () => ({ ok: true, team: { id: "T1", name: "Acme" } }));

    await expect(
      exchangeSlackOAuthCode({
        clientId: "1",
        clientSecret: "s",
        code: "c",
        redirectUri: "https://app.example.com/slack/oauth",
        client: { oauth: { v2: { access } } },
      }),
    ).rejects.toMatchObject({ code: "missing_bot_token" });
  });
});
