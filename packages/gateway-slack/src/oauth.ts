/**
 * Installing a Slack app in someone's workspace with OAuth v2: the link that sends them to Slack,
 * and the exchange of the code Slack sends back for that workspace's bot token.
 *
 * @see https://api.slack.com/authentication/oauth-v2
 */

/** The part of `@slack/web-api`'s `WebClient` the exchange uses. */
export interface SlackOAuthClient {
  readonly oauth: {
    readonly v2: {
      access(args: {
        client_id: string;
        client_secret: string;
        code: string;
        redirect_uri: string;
      }): Promise<{
        access_token?: string;
        bot_user_id?: string;
        app_id?: string;
        scope?: string;
        team?: { id?: string; name?: string };
      }>;
    };
  };
}

/** A workspace the app was just installed in. */
export interface SlackInstallation {
  readonly teamId: string;
  readonly teamName: string;
  /** The bot token for this workspace, beginning `xoxb-`. Store it as a secret. */
  readonly botToken: string;
  readonly botUserId: string;
  readonly appId: string;
  /** The bot scopes the workspace granted. */
  readonly scopes: readonly string[];
}

/** Raised when Slack refuses the exchange, with Slack's error code (`invalid_code`, …). */
export class SlackOAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SlackOAuthError";
  }
}

/**
 * The link to Slack's consent screen. `state` comes back unchanged on the redirect: make it a
 * one-time value tied to whoever started the install, and check it before exchanging the code.
 */
export function slackInstallUrl(opts: {
  clientId: string;
  scopes: readonly string[];
  redirectUri: string;
  state: string;
}): string {
  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.searchParams.set("client_id", opts.clientId);
  url.searchParams.set("scope", opts.scopes.join(","));
  url.searchParams.set("redirect_uri", opts.redirectUri);
  url.searchParams.set("state", opts.state);
  return url.toString();
}

function slackErrorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "data" in err) {
    const data = err.data;
    if (
      typeof data === "object" &&
      data !== null &&
      "error" in data &&
      typeof data.error === "string"
    ) {
      return data.error;
    }
  }
  return "platform_error";
}

/**
 * Exchanges the `code` of Slack's redirect for the installation. Fails with {@link SlackOAuthError}
 * carrying Slack's code, and never puts the client secret in the message.
 */
export async function exchangeSlackOAuthCode(opts: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  /** Default: a `WebClient` of `@slack/web-api`, which then has to be installed. */
  client?: SlackOAuthClient;
}): Promise<SlackInstallation> {
  const client = opts.client ?? (await oauthClient());
  let answer: Awaited<ReturnType<SlackOAuthClient["oauth"]["v2"]["access"]>>;
  try {
    answer = await client.oauth.v2.access({
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      code: opts.code,
      redirect_uri: opts.redirectUri,
    });
  } catch (err) {
    const code = slackErrorCode(err);
    throw new SlackOAuthError(code, `Slack refused the OAuth code exchange: ${code}`);
  }
  if (typeof answer.access_token !== "string" || typeof answer.bot_user_id !== "string") {
    throw new SlackOAuthError(
      "missing_bot_token",
      "Slack answered the OAuth exchange without a bot token; the install must ask for bot scopes",
    );
  }
  const teamId = answer.team?.id;
  if (typeof teamId !== "string") {
    throw new SlackOAuthError(
      "missing_team",
      "Slack answered the OAuth exchange without a workspace",
    );
  }
  return {
    teamId,
    teamName: answer.team?.name ?? teamId,
    botToken: answer.access_token,
    botUserId: answer.bot_user_id,
    appId: answer.app_id ?? "",
    scopes: (answer.scope ?? "").split(",").filter((s) => s !== ""),
  };
}

async function oauthClient(): Promise<SlackOAuthClient> {
  try {
    const { WebClient } = await import("@slack/web-api");
    return new WebClient();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`exchangeSlackOAuthCode needs @slack/web-api, or a client: ${reason}`);
  }
}
