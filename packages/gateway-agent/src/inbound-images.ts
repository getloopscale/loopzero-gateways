/**
 * What the agent is sent for an event that carries images: the prompt and the images' bytes.
 *
 * An image that cannot be read, is too large, or is past the count limit is left out and named in
 * a bracketed line under the prompt, so the model can say what it did not see.
 */

import type { MessageEvent } from "loopzero-gateway";

/** The most images of one message handed to the agent. */
export const MAX_INBOUND_IMAGES = 4;

/** The largest image handed to the agent. */
export const MAX_INBOUND_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * An inline image of a user message, in the shape `Agent.send` of `loopzero-sdk` takes.
 *
 * @public
 */
export interface UserImage {
  /** The bytes, base64-encoded. */
  readonly data: string;
  readonly mimeType: string;
}

/**
 * A user message with images, in the shape `Agent.send` of `loopzero-sdk` takes.
 *
 * @public
 */
export interface UserMessage {
  readonly text: string;
  readonly images: UserImage[];
}

async function readOne(
  image: NonNullable<MessageEvent["images"]>[number],
): Promise<UserImage | string> {
  if (image.size !== undefined && image.size > MAX_INBOUND_IMAGE_BYTES) {
    return `[An attached image of ${image.size} bytes was left out: at most 5 MiB each is read.]`;
  }
  let bytes: Uint8Array;
  try {
    bytes = await image.read();
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return `[An attached image could not be read: ${reason}]`;
  }
  if (bytes.length > MAX_INBOUND_IMAGE_BYTES) {
    return `[An attached image of ${bytes.length} bytes was left out: at most 5 MiB each is read.]`;
  }
  return { data: Buffer.from(bytes).toString("base64"), mimeType: image.mediaType };
}

/**
 * `prompt` alone when `event` carries no image; otherwise the prompt with the images read, and a
 * line for each one left out.
 */
export async function messageFor(
  prompt: string,
  event: MessageEvent,
): Promise<string | UserMessage> {
  const carried = event.images ?? [];
  if (carried.length === 0) return prompt;
  const read = await Promise.all(carried.slice(0, MAX_INBOUND_IMAGES).map(readOne));
  const notes = read.filter((entry): entry is string => typeof entry === "string");
  const extra = carried.length - MAX_INBOUND_IMAGES;
  if (extra > 0) {
    notes.push(
      `[${extra} more attached image${extra === 1 ? " was" : "s were"} left out: at most ${MAX_INBOUND_IMAGES} are read per message.]`,
    );
  }
  const images = read.filter((entry): entry is UserImage => typeof entry !== "string");
  const text = [prompt, ...notes].filter((part) => part.length > 0).join("\n\n");
  return images.length === 0 ? text : { text, images };
}
