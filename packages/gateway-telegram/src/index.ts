// loopzero-gateway-telegram — public API.
// Implementation lands in Phase 5 (T5.1) of the gateway-v0.1 plan.

export { TelegramAdapter, type TelegramAdapterOptions } from "./adapter.js";
export {
  parseButtonPress,
  type TelegramButtonPress,
  type TelegramButtonPressChannel,
} from "./button-press.js";
export { telegramChannel } from "./channel.js";
export { ConfigurationError } from "./errors.js";
export {
  type PolicyContext,
  shouldRespondInChat,
  stripBotMention,
} from "./group-policy.js";
export { parseInbound } from "./parse-inbound.js";
export { splitForTelegram } from "./split.js";
