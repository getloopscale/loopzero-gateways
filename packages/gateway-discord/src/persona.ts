/**
 * Posting under another name and picture in a guild channel, through a webhook the bot owns there.
 *
 * Discord has no "post as" option for a bot message. A webhook message carries its own `username`
 * and `avatar_url`, so an app that speaks as several personas keeps one webhook per channel and
 * names each message. A thread has no webhooks of its own: the message goes through its parent
 * channel's webhook with `thread_id`. A direct message has no webhooks at all.
 *
 * @see https://discord.com/developers/docs/resources/webhook#execute-webhook
 */

import { Routes } from "discord.js";

/** The name and picture a message is posted under. */
export interface DiscordPersona {
  /** 1 to 80 characters. Discord refuses a name containing "discord" or "clyde". */
  readonly username: string;
  /** A public `https` address Discord can fetch the picture from. */
  readonly avatarUrl: string;
}

/** The part of discord.js's `REST` client the webhook calls use. */
export interface DiscordRestCalls {
  get(route: `/${string}`, options?: unknown): Promise<unknown>;
  post(route: `/${string}`, options?: unknown): Promise<unknown>;
}

/** A webhook the bot can post through: its id and token. */
export interface ChannelWebhook {
  readonly id: string;
  readonly token: string;
}

/** The name the bot gives the webhook it creates in a channel. */
export const PERSONA_WEBHOOK_NAME = "LoopZero personas";

function webhookOf(value: unknown, applicationId: string | undefined): ChannelWebhook | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const id = "id" in value ? value.id : undefined;
  const token = "token" in value ? value.token : undefined;
  const app = "application_id" in value ? value.application_id : undefined;
  if (typeof id !== "string" || typeof token !== "string") return undefined;
  // A webhook someone else made answers without a token; one another app made is not ours to use.
  if (applicationId !== undefined && app !== applicationId) return undefined;
  return { id, token };
}

/**
 * The channel's webhook this application created, or a new one. Listing a channel's webhooks and
 * creating one both need the Manage Webhooks permission in that channel.
 */
export async function findOrCreateWebhook(
  rest: DiscordRestCalls,
  channelId: string,
  applicationId: string | undefined,
): Promise<ChannelWebhook> {
  const listed = await rest.get(Routes.channelWebhooks(channelId));
  if (Array.isArray(listed)) {
    for (const item of listed) {
      const found = webhookOf(item, applicationId);
      if (found !== undefined) return found;
    }
  }
  const created = await rest.post(Routes.channelWebhooks(channelId), {
    body: { name: PERSONA_WEBHOOK_NAME },
  });
  const webhook = webhookOf(created, undefined);
  if (webhook === undefined) {
    throw new Error(`Discord created a webhook in channel ${channelId} without a token`);
  }
  return webhook;
}

/**
 * Posts one message through `webhook` under `persona`, in the thread `threadId` when given, and
 * gives the message id. Mentions in the text do not ping anyone: a persona speaks, it does not
 * summon.
 */
export async function executeWebhook(
  rest: DiscordRestCalls,
  webhook: ChannelWebhook,
  persona: DiscordPersona,
  content: string,
  threadId: string | undefined,
): Promise<string> {
  const query = new URLSearchParams({ wait: "true" });
  if (threadId !== undefined) query.set("thread_id", threadId);
  const sent = await rest.post(Routes.webhook(webhook.id, webhook.token), {
    body: {
      content,
      username: persona.username,
      avatar_url: persona.avatarUrl,
      allowed_mentions: { parse: [] },
    },
    query,
    auth: false,
  });
  if (typeof sent === "object" && sent !== null && "id" in sent && typeof sent.id === "string") {
    return sent.id;
  }
  throw new Error("Discord answered a webhook message without its id");
}
