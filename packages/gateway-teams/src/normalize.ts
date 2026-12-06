/**
 * Normalize a `@microsoft/teams.api` `MessageActivity` into our portable
 * `TeamsMessageEvent` (ADR D318 + EC-3 + EC-4 + EC-9 absorbed).
 *
 * @internal
 */

import type { TeamsMessageEvent } from "loopzero-gateway";

import { deferTeamsAudio, type TeamsFileSource } from "./read-audio.js";

/**
 * Sentinel runtime export — workaround for rollup-plugin-dts deep type-only
 * re-export bug. The marker is INTENTIONALLY orphan: it forces rollup-plugin-dts
 * to keep the module in the bundle so re-exports from `index.ts` resolve.
 *
 * @knipignore
 */
export const __normalizeMarker: unique symbol = Symbol("normalize");

/**
 * EC-9 absorbed: regex tolerates HTML attributes inside `<at>` tags
 * (e.g. `<at type="user" mri="...">Bot</at>`).
 *
 * Note: the SDK already strips mentions when `activity.mentions.stripText: true`
 * is set on `AppOptions`. We keep this helper as a fallback / explicit cleanup
 * path for tests + callers who consume the raw text directly.
 */
export function stripTeamsMentions(text: string, botDisplayName?: string): string {
  // `<at ATTRS?>NAME</at>` — strip outer tags (with optional attributes), keep inner text.
  let cleaned = text.replace(/<at(?:\s+[^>]*)?>([^<]*)<\/at>/gi, "$1");
  if (botDisplayName !== undefined && botDisplayName.length > 0) {
    const escaped = botDisplayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    cleaned = cleaned.replace(new RegExp(escaped, "g"), "");
  }
  return cleaned.replace(/\s+/g, " ").trim();
}

interface MessageActivityShape {
  type?: string;
  id?: string;
  text?: string;
  timestamp?: string;
  attachments?: unknown;
  from?: {
    id?: string;
    name?: string;
    aadObjectId?: string;
  };
  conversation?: {
    id?: string;
    tenantId?: string;
    conversationType?: string;
    name?: string;
  };
  channelData?: {
    channel?: { id?: string };
    team?: { id?: string };
    teamsChannelId?: string;
    teamsTeamId?: string;
    tenant?: { id?: string };
  };
}

function channelMapping(
  conv: MessageActivityShape["conversation"],
  channelData: MessageActivityShape["channelData"],
): { type: "dm" | "group"; topicId?: string } {
  const convType = conv?.conversationType;
  // EC-3: unknown / undefined conversationType defaults to "dm" with warn.
  switch (convType) {
    case "personal":
      return { type: "dm" };
    case "groupChat":
      return { type: "group" };
    case "channel": {
      const topicId = channelData?.channel?.id ?? channelData?.teamsChannelId;
      return topicId !== undefined ? { type: "group", topicId } : { type: "group" };
    }
    default:
      // EC-3: don't crash on system / typing / conversationUpdate activities.
      if (convType !== undefined) {
        console.warn(`[teams] unknown conversationType: ${convType} — defaulting to dm`);
      }
      return { type: "dm" };
  }
}

/**
 * Turn a Teams activity payload into a `TeamsMessageEvent`.
 *
 * Accepts `unknown` and tolerates a malformed or partial activity: missing conversation data yields
 * an event with `"unknown"` in place of the id rather than a throw. Pass `botDisplayName` to have
 * the bot's own mention stripped from the text. Pass `fileSource` to have the first audio file the
 * user sent carried as `audio`, read on demand (row H-2).
 */
export function normalizeTeamsActivity(
  activity: unknown,
  botDisplayName?: string,
  fileSource?: TeamsFileSource,
): TeamsMessageEvent {
  const act = (activity ?? {}) as MessageActivityShape;
  const convId = act.conversation?.id ?? "unknown";
  const mapping = channelMapping(act.conversation, act.channelData);
  // EC-4: sender fallback chain.
  const senderId = act.from?.id ?? act.from?.aadObjectId ?? "anonymous";
  const text = stripTeamsMentions(act.text ?? "", botDisplayName);
  const receivedAt = receivedAtOf(act.timestamp);

  const channel = channelOf(convId, mapping);

  const teams: TeamsMessageEvent["teams"] = {
    activityId: act.id ?? "unknown",
    conversationId: convId,
    conversationType: act.conversation?.conversationType ?? "personal",
    tenantId: act.conversation?.tenantId,
    channelId: act.channelData?.channel?.id ?? act.channelData?.teamsChannelId,
    teamId: act.channelData?.team?.id ?? act.channelData?.teamsTeamId,
    raw: activity,
  };

  const audio = audioOf(act, fileSource);

  return {
    id: act.id ?? "unknown",
    platform: "teams",
    sender: {
      id: senderId,
      displayName: act.from?.name,
    },
    channel,
    text,
    receivedAt,
    ...(audio === undefined ? {} : { audio }),
    teams,
  };
}

/** The event's channel: the conversation, with its topic when it is a channel post. */
function channelOf(
  convId: string,
  mapping: { type: "dm" | "group"; topicId?: string },
): TeamsMessageEvent["channel"] {
  return mapping.topicId !== undefined
    ? { id: convId, type: mapping.type, topicId: mapping.topicId }
    : { id: convId, type: mapping.type };
}

/** The activity's timestamp in ms since the epoch, or now when it has none that parses. */
function receivedAtOf(timestamp: string | undefined): number {
  if (typeof timestamp !== "string") return Date.now();
  const t = Date.parse(timestamp);
  return Number.isFinite(t) ? t : Date.now();
}

/** The deferred audio of the activity's first audio file, read in the file's tenant. */
function audioOf(act: MessageActivityShape, fileSource: TeamsFileSource | undefined) {
  if (fileSource === undefined) return undefined;
  const activityTenantId =
    act.channelData?.tenant?.id ?? act.conversation?.tenantId ?? fileSource.activityTenantId;
  return deferTeamsAudio(act.attachments, {
    ...fileSource,
    ...(activityTenantId === undefined ? {} : { activityTenantId }),
  });
}
