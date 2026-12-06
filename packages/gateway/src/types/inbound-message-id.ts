import type { MessageEvent } from "./message-event.js";

/**
 * The id the platform gave an inbound message, which is what a reply target and `react` take:
 * `event.id` is the gateway's own id (for Telegram `tg-<chat>-<message>`). Falls back to
 * `event.id` for a platform whose payload carries none of the known fields.
 *
 * @public
 */
export function inboundMessageId(event: MessageEvent): string {
  const payload = (event as unknown as Record<string, unknown>)[event.platform];
  if (typeof payload !== "object" || payload === null) return event.id;
  const fields = payload as Record<string, unknown>;
  for (const key of ["messageId", "wamid", "ts"]) {
    const value = fields[key];
    if (typeof value === "number" && key === "messageId") return String(value);
    if (typeof value === "string" && value !== "") return value;
  }
  return event.id;
}
