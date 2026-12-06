/**
 * `loopzero-gateway-teams` — public API.
 *
 * Microsoft Teams adapter for `loopzero-gateway`, built on `@microsoft/teams.apps@^2`.
 *
 * @public
 */

// Re-export for consumer ergonomics.
export type { TeamsMessageEvent } from "loopzero-gateway";
export type {
  TeamsActivityVerifierOptions,
  TeamsActivityVerifyResult,
  TeamsCloudEndpoints,
} from "./activity-verifier.js";
export { teamsActivityVerifier } from "./activity-verifier.js";
export { TeamsAdapter } from "./adapter.js";
export { teamsChannel } from "./channel.js";

export { mapTeamsError } from "./errors.js";
export { normalizeTeamsActivity, stripTeamsMentions } from "./normalize.js";
export type { TeamsFileAccessToken } from "./read-audio.js";
export { splitForTeams } from "./split.js";
export type { TeamsAdapterOptions } from "./types.js";
