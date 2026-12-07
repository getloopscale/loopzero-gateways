/** The "Add to Discord" link and the OAuth code exchange; the token endpoint is stubbed. */

import { PermissionFlagsBits } from "discord.js";
import { describe, expect, it, vi } from "vitest";

import {
  DISCORD_PERSONA_PERMISSIONS,
  DiscordOAuthError,
  discordInstallUrl,
  exchangeDiscordOAuthCode,
} from "../src/oauth.js";

const OPTS = {
  clientId: "123",
  clientSecret: "fixture-secret",
  code: "c0de",
  redirectUri: "https://gtm.example/api/connect/discord/callback",
};

describe("discordInstallUrl", () => {
  it("asks for the bot scope with the persona permissions and a code back", () => {
    const url = new URL(
      discordInstallUrl({ clientId: "123", redirectUri: OPTS.redirectUri, state: "s1" }),
    );

    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "123",
      scope: "bot",
      permissions: String(DISCORD_PERSONA_PERMISSIONS),
      integration_type: "0",
      response_type: "code",
      redirect_uri: OPTS.redirectUri,
      state: "s1",
    });
  });

  it("includes Manage Webhooks, which posting as a persona needs", () => {
    expect(DISCORD_PERSONA_PERMISSIONS & PermissionFlagsBits.ManageWebhooks).toBe(
      PermissionFlagsBits.ManageWebhooks,
    );
  });
});

describe("exchangeDiscordOAuthCode", () => {
  it("posts the code and gives the server Discord names in its answer", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ access_token: "a", guild: { id: "g1", name: "LoopScale" } }),
    );

    const got = await exchangeDiscordOAuthCode({
      ...OPTS,
      fetch: fetch as typeof globalThis.fetch,
    });

    expect(got).toEqual({ guildId: "g1", guildName: "LoopScale" });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://discord.com/api/v10/oauth2/token");
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("c0de");
    expect(body.get("redirect_uri")).toBe(OPTS.redirectUri);
  });

  it("raises Discord's error code, without the secret in the message", async () => {
    const fetch = vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));

    const failure = await exchangeDiscordOAuthCode({
      ...OPTS,
      fetch: fetch as typeof globalThis.fetch,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(DiscordOAuthError);
    expect((failure as DiscordOAuthError).code).toBe("invalid_grant");
    expect((failure as Error).message).not.toContain("fixture-secret");
  });

  it("refuses an answer that names no server", async () => {
    const fetch = vi.fn(async () => Response.json({ access_token: "a" }));

    await expect(
      exchangeDiscordOAuthCode({ ...OPTS, fetch: fetch as typeof globalThis.fetch }),
    ).rejects.toMatchObject({ code: "missing_guild" });
  });
});
