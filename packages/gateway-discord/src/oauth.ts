/**
 * Adding a Discord bot to someone's server with OAuth2: the link to Discord's consent screen, and
 * the exchange of the code Discord sends back, which names the server the bot joined.
 *
 * One bot token serves every server, so the install yields no token to keep. What the app needs is
 * the server's id, and the exchange is how it learns that id from Discord itself rather than from
 * the redirect's query, which anyone could edit.
 *
 * @see https://discord.com/developers/docs/topics/oauth2#advanced-bot-authorization
 */

import { PermissionFlagsBits } from "discord.js";

/**
 * What a bot that answers as several personas needs in a channel: read and send messages, read
 * the history of a thread, react, start and post in threads, and keep the webhook it posts
 * personas through.
 */
export const DISCORD_PERSONA_PERMISSIONS: bigint =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.SendMessagesInThreads |
  PermissionFlagsBits.CreatePublicThreads |
  PermissionFlagsBits.ReadMessageHistory |
  PermissionFlagsBits.AddReactions |
  PermissionFlagsBits.ManageWebhooks;

/** A server the bot was just added to. */
export interface DiscordInstallation {
  readonly guildId: string;
  readonly guildName: string;
}

/** Raised when Discord refuses the exchange, with Discord's error code (`invalid_grant`, …). */
export class DiscordOAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DiscordOAuthError";
  }
}

/**
 * The link that adds the bot to a server. `state` comes back unchanged on the redirect: make it a
 * one-time value tied to whoever started the install, and check it before exchanging the code.
 */
export function discordInstallUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
  /** Default: {@link DISCORD_PERSONA_PERMISSIONS}. */
  permissions?: bigint;
}): string {
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", opts.clientId);
  url.searchParams.set("scope", "bot");
  url.searchParams.set("permissions", String(opts.permissions ?? DISCORD_PERSONA_PERMISSIONS));
  url.searchParams.set("integration_type", "0");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", opts.redirectUri);
  url.searchParams.set("state", opts.state);
  return url.toString();
}

function stringField(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null || !(key in value)) return undefined;
  const field: unknown = Reflect.get(value, key);
  return typeof field === "string" ? field : undefined;
}

/**
 * Exchanges the `code` of Discord's redirect for the server the bot joined. Fails with
 * {@link DiscordOAuthError} carrying Discord's code, and never puts the client secret in the
 * message.
 */
export async function exchangeDiscordOAuthCode(opts: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  /** Default: the global `fetch`. A seam for tests. */
  fetch?: typeof fetch;
}): Promise<DiscordInstallation> {
  const send = opts.fetch ?? fetch;
  let response: Response;
  try {
    response = await send("https://discord.com/api/v10/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: opts.code,
        redirect_uri: opts.redirectUri,
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
      }),
    });
  } catch (err) {
    throw new DiscordOAuthError(
      "network_error",
      `Discord could not be reached for the OAuth exchange: ${(err as Error).message}`,
    );
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const code = stringField(answer, "error") ?? `http_${String(response.status)}`;
    throw new DiscordOAuthError(code, `Discord refused the OAuth code exchange: ${code}`);
  }
  const guild =
    typeof answer === "object" && answer !== null ? Reflect.get(answer, "guild") : undefined;
  const guildId = stringField(guild, "id");
  if (guildId === undefined) {
    throw new DiscordOAuthError(
      "missing_guild",
      "Discord answered the OAuth exchange without a server; the install must ask for the bot scope",
    );
  }
  return { guildId, guildName: stringField(guild, "name") ?? guildId };
}
