// loopzero-gateway-discord — public API.

export { DiscordAdapter, type DiscordAdapterOptions, type ThreadResult } from "./adapter.js";
export { discordChannel } from "./channel.js";
export {
  DISCORD_PERSONA_PERMISSIONS,
  type DiscordInstallation,
  DiscordOAuthError,
  discordInstallUrl,
  exchangeDiscordOAuthCode,
} from "./oauth.js";
export { type DiscordPersona, PERSONA_WEBHOOK_NAME } from "./persona.js";
export { splitForDiscord } from "./split.js";
