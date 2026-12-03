/**
 * A verified Talk webhook body to a `NextcloudTalkMessageEvent`.
 *
 * @public
 */

import type { NextcloudTalkMessageEvent } from "loopzero-gateway";

/**
 * The fields of a Talk bot webhook body the adapter reads. Talk sends ActivityStreams-shaped JSON;
 * the Q6 probe recorded `Join` and `Create` bodies of this shape on spreed 21.1.11.
 *
 * @public
 */
export interface TalkWebhookBody {
  readonly type?: string;
  readonly actor?: { readonly type?: string; readonly id?: string; readonly name?: string };
  readonly object?: {
    readonly id?: string;
    /** A JSON string, `{"message": "...", "parameters": {...}}`. */
    readonly content?: string;
    readonly inReplyTo?: { readonly object?: { readonly id?: string } };
  };
  readonly target?: { readonly id?: string };
}

/** Why a body gave no event: `ignored` is expected traffic, the others are logged by the caller. */
export type TalkBodyOutcome =
  | { readonly kind: "event"; readonly event: NextcloudTalkMessageEvent }
  | { readonly kind: "ignored" }
  | { readonly kind: "unreadable"; readonly reason: string };

/**
 * Read one verified body. A `Create` from a `Person` with a room, an id and a readable `content`
 * becomes an event whose channel is the room, a `group`; any other activity (`Join`, `Leave`, a
 * message from a bot or a federated `Application`) is `ignored`. A `Create` from a person whose
 * `content` is not JSON with a string `message` is `unreadable`.
 *
 * @param body - the parsed webhook body
 * @param receivedAt - when it arrived, in ms since the epoch
 * @public
 */
export function talkBodyToMessageEvent(body: TalkWebhookBody, receivedAt: number): TalkBodyOutcome {
  const { actor, object, target } = body;
  if (body.type !== "Create" || actor?.type !== "Person") return { kind: "ignored" };
  if (actor.id === undefined || object?.id === undefined || target?.id === undefined) {
    return { kind: "unreadable", reason: "a Create without actor.id, object.id or target.id" };
  }
  const text = messageOf(object.content);
  if (text === undefined) {
    return { kind: "unreadable", reason: `message ${object.id}: its content is not Talk's JSON` };
  }
  const replyToId = object.inReplyTo?.object?.id;
  return {
    kind: "event",
    event: {
      id: object.id,
      platform: "nextcloud_talk",
      sender: { id: actor.id, displayName: actor.name ?? actor.id },
      channel: { id: target.id, type: "group" },
      text,
      receivedAt,
      nextcloud_talk: {
        roomToken: target.id,
        messageId: object.id,
        actorId: actor.id,
        ...(replyToId === undefined ? {} : { replyToId }),
        raw: body,
      },
    },
  };
}

/**
 * The `message` field of Talk's JSON `content` with its placeholders rendered, or `undefined` when
 * there is no string `message`.
 *
 * Talk sends `content` as "A JSON encoded dictionary with a `message` and `parameters` key", and
 * its chat view renders each `{key}` placeholder from `parameters[key]`
 * (https://nextcloud-talk.readthedocs.io/en/latest/bots/). Every rich object has a required
 * `name` (Nextcloud's `RichObjectStrings/Definitions.php`), so a placeholder becomes that name,
 * as the chat view shows it. A `file` (a shared file, a voice message) becomes a note naming the
 * file and its media type: a bot holds only its shared secret and cannot download it, and the raw
 * `{file}` told the agent nothing. A placeholder with no named parameter is left as it is.
 */
function messageOf(content: string | undefined): string | undefined {
  if (content === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Not JSON: the caller reports the body as unreadable, naming the message id.
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const { message, parameters } = parsed as { message?: unknown; parameters?: unknown };
  if (typeof message !== "string") return undefined;
  return renderPlaceholders(message, parameters);
}

/** `message` with each `{key}` that names a parameter with a string `name` replaced by its text. */
function renderPlaceholders(message: string, parameters: unknown): string {
  // An empty parameter list arrives as `[]`, not `{}`: PHP encodes an empty array as a list.
  if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters)) {
    return message;
  }
  const byKey = parameters as Record<string, unknown>;
  return message.replace(/\{([A-Za-z0-9_.-]+)\}/g, (placeholder, key: string) => {
    const rendered = Object.hasOwn(byKey, key) ? renderParameter(byKey[key]) : undefined;
    return rendered ?? placeholder;
  });
}

/** The text a rich object renders as, or `undefined` when it has no string `name`. */
function renderParameter(parameter: unknown): string | undefined {
  if (typeof parameter !== "object" || parameter === null) return undefined;
  const { type, name, mimetype } = parameter as {
    type?: unknown;
    name?: unknown;
    mimetype?: unknown;
  };
  if (typeof name !== "string") return undefined;
  if (type !== "file") return name;
  const mediaType = typeof mimetype === "string" && mimetype.length > 0 ? ` (${mimetype})` : "";
  return `[file ${JSON.stringify(name)}${mediaType}, not downloadable by this bot]`;
}
