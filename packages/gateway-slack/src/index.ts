/**
 * Public API for `loopzero-gateway-slack`.
 *
 * @public
 */

export {
  type CommandResponseOptions,
  SlackAdapter,
  type SlackAdapterOptions,
} from "./adapter.js";
export { readSlackButtonPress, SLACK_BUTTONS, type SlackButtonPress } from "./buttons.js";
export { slackChannel } from "./channel.js";
export { mapSlackError } from "./errors.js";
export {
  type BoltMessageBody,
  type NormalizeOptions,
  normalizeSlackCommand,
  normalizeSlackEvent,
  type SlashCommandPayload,
} from "./normalize.js";
export { splitForSlack } from "./split.js";
