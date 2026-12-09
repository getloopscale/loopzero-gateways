/**
 * `loopzero-gateway-slack/workspace`: a Slack app installed in many workspaces, over HTTP. Separate
 * from the package root so an app that never opens a Socket Mode connection does not load
 * `@slack/bolt`; it needs `@slack/web-api` instead.
 *
 * @public
 */

export { readSlackButtonPress, SLACK_BUTTONS, type SlackButtonPress } from "./buttons.js";
export {
  exchangeSlackOAuthCode,
  type SlackInstallation,
  type SlackOAuthClient,
  SlackOAuthError,
  slackInstallUrl,
} from "./oauth.js";
export type { SlackPersona } from "./web-calls.js";
export {
  readSlackEvent,
  SlackWorkspaceAdapter,
  type SlackWorkspaceAdapterOptions,
  type SlackWorkspaceClient,
} from "./workspace.js";
