/**
 * Inbound dispatch pipeline (D403, EC-2).
 *
 * Order matters — these checks compose:
 *
 * 1. Loop guard: drop bot's own posts (D275 mirror).
 * 2. DM channels: always respond.
 * 3. `requireMention === false`: respond.
 * 4. **Metadata.mentions** array contains bot user-id → respond (PRIORITY).
 * 5. **Word-boundary text regex** `\b@${botUsername}\b` → respond.
 * 6. Else: ignore.
 *
 * EC-2: substring match (`post.message.includes("@loopzero")`) catches
 * `@loopzero_dept` and dispatches false-positive. The fix is two-fold:
 * prefer the unambiguous `metadata.mentions` array (API-provided
 * user-ids), and when text fallback is required, use `\b` boundaries.
 */

import type { MattermostPost } from "./types.js";

/** @knipignore — input shape for `shouldRespond`; useful for callers wrapping the filter pipeline. */
export interface ShouldRespondOptions {
  readonly post: MattermostPost;
  /** `"dm"` for a thread inside a direct message too; `isDirect` in normalize.ts tells. */
  readonly channelType: "dm" | "group" | "thread";
  readonly botUserId: string;
  readonly botUsername: string;
  readonly requireMention: boolean;
}

/**
 * Decide whether the bot should answer a post.
 *
 * Three rules in order: never answer itself (the loop guard), always answer a direct message, and in
 * a channel answer only when mentioned unless `requireMention` is turned off. The mention default
 * is what keeps a bot added to a busy channel from replying to every message in it.
 */
export function shouldRespond(opts: ShouldRespondOptions): boolean {
  const { post, channelType, botUserId, botUsername, requireMention } = opts;
  // 1. Loop guard.
  if (post.user_id === botUserId) return false;
  // 2. DM — always.
  if (channelType === "dm") return true;
  // 3. Opt-out of mention enforcement.
  if (!requireMention) return true;
  // 4. metadata.mentions takes priority — never ambiguous.
  const mentioned = post.metadata?.mentions?.includes(botUserId) ?? false;
  if (mentioned) return true;
  // 5. Text fallback with word boundary (EC-2).
  if (botUsername.length > 0 && hasMentionWithBoundary(post.message, botUsername)) {
    return true;
  }
  return false;
}

/**
 * Whether a post mentions the bot, by `metadata.mentions` or by the text with a word boundary.
 *
 * Independent of `requireMention` and of the loop guard.
 */
export function isBotMentioned(
  post: MattermostPost,
  botUserId: string,
  botUsername: string,
): boolean {
  if (post.metadata?.mentions?.includes(botUserId) ?? false) return true;
  return botUsername.length > 0 && hasMentionWithBoundary(post.message, botUsername);
}

/**
 * Word-boundary match for `@${botUsername}`. Word boundaries land at
 * the end of the username: letters, digits, `_`, `.` and `-` belong to one, except that Mattermost
 * reads trailing `.` and `-` as punctuation. So `@loopzero.` matches and `@loopzero-ops` does not.
 *
 * @public — exported for unit tests + consumer-side reuse.
 */
export function hasMentionWithBoundary(text: string, botUsername: string): boolean {
  // Escape regex metacharacters in username (Mattermost allows `.`, `_`, `-`).
  const safe = botUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[^\\w])@${safe}(?![.-]*\\w)`, "u");
  return re.test(text);
}
