/**
 * A press of a `callback` button, read from a Telegram `callback_query` update.
 *
 * Telegram sends the press as its own update kind, not as a message, so it gets its own shape and
 * its own handler (`TelegramAdapter.onButtonPress`) instead of a `MessageEvent`. The press must be
 * answered (`TelegramAdapter.answerButtonPress`) within Telegram's time limit, or the person's
 * client keeps showing a spinner on the button.
 */

/** Where the pressed button's message is, in the gateway's channel shape. */
export interface TelegramButtonPressChannel {
  readonly id: string;
  readonly type: "dm" | "group";
  /** The forum topic of the message, in a supergroup with topics. */
  readonly topicId?: string;
}

/**
 * One press of a `callback` button.
 *
 * @public
 */
export interface TelegramButtonPress {
  /** The callback query id, which `answerButtonPress` takes. */
  readonly id: string;
  /** The `data` of the button that was pressed, as it was sent. */
  readonly data: string;
  /** Who pressed it. */
  readonly from: { readonly id: string; readonly username?: string; readonly firstName?: string };
  /**
   * The chat of the message the button is on. Absent when Telegram did not send the message (a
   * message from an inline query, or one too old for Telegram to include).
   */
  readonly channel?: TelegramButtonPressChannel;
  /** The id of the message the button is on, when Telegram sent the message. */
  readonly messageId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** The chat and message id of the pressed button's message, when Telegram sent them. */
function messageOf(
  message: unknown,
): { channel: TelegramButtonPressChannel; messageId: string } | undefined {
  if (!isRecord(message) || !isId(message.message_id) || !isRecord(message.chat)) return undefined;
  const chat = message.chat;
  if (!isId(chat.id) || typeof chat.type !== "string") return undefined;
  const topic = message.is_topic_message === true ? message.message_thread_id : undefined;
  return {
    channel: {
      id: String(chat.id),
      type: chat.type === "private" ? "dm" : "group",
      ...(isId(topic) ? { topicId: String(topic) } : {}),
    },
    messageId: String(message.message_id),
  };
}

/**
 * The button press an update carries, or `null` for any other update, a press with no `data` (a
 * game button) or a malformed body. Never throws, for the same reason `parseInbound` never does:
 * the caller is a webhook handler that must still answer 200.
 *
 * @public
 */
export function parseButtonPress(payload: unknown): TelegramButtonPress | null {
  if (!isRecord(payload) || !isRecord(payload.callback_query)) return null;
  const query = payload.callback_query;
  if (typeof query.id !== "string" || typeof query.data !== "string") return null;
  const from = query.from;
  if (!isRecord(from) || !isId(from.id)) return null;
  const message = messageOf(query.message);
  return {
    id: query.id,
    data: query.data,
    from: {
      id: String(from.id),
      ...(typeof from.username === "string" ? { username: from.username } : {}),
      ...(typeof from.first_name === "string" ? { firstName: from.first_name } : {}),
    },
    ...(message ?? {}),
  };
}
