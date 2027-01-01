/**
 * The pictures and documents of a Baileys message, as the fields that describe them before any
 * download. The media key and path stay in the raw envelope, which Baileys' own download reads.
 *
 * A video goes among the files: the gateway has no kind for an inbound one, and a file the app
 * cannot open is answered, while a dropped message is not.
 */

import { deferInboundAudio, InboundAudioReadError, type InboundFile } from "loopzero-gateway";

/** What a received picture or document says about itself. */
export interface BaileysFileFields {
  readonly kind: "image" | "file";
  readonly mediaType: string;
  /** What the sender wrote under it. */
  readonly caption: string | undefined;
  readonly filename: string | undefined;
  /** The size in bytes. */
  readonly size: number | undefined;
}

/** WAProto message fields that carry a file, with the media type of one that names none. */
const FILE_FIELDS = [
  ["imageMessage", "image", "image/jpeg"],
  ["documentMessage", "file", "application/octet-stream"],
  ["videoMessage", "file", "video/mp4"],
] as const;

const asText = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

/** The file `message` itself carries, or `undefined`. Wrappers are the caller's to open. */
export function fileFieldsOf(
  message: Record<string, unknown>,
  readNumber: (value: unknown) => number | undefined,
): BaileysFileFields | undefined {
  for (const [field, kind, usual] of FILE_FIELDS) {
    const found = message[field];
    if (typeof found !== "object" || found === null) continue;
    const fields = found as Record<string, unknown>;
    return {
      kind,
      mediaType: asText(fields.mimetype) ?? usual,
      caption: asText(fields.caption),
      filename: asText(fields.fileName),
      size: readNumber(fields.fileLength),
    };
  }
  return undefined;
}

/**
 * A file read on demand, under the same bounds as inbound audio: 20 MiB and 30 seconds. A failure
 * names the reason and never the address of the media.
 */
export function deferFile(
  fields: BaileysFileFields,
  request: Parameters<typeof deferInboundAudio>[0]["request"],
): InboundFile {
  const { mediaType, filename, size } = fields;
  const bounded = deferInboundAudio({
    platform: "whatsapp",
    mediaType,
    request,
    ...(size !== undefined ? { size } : {}),
  });
  return {
    read: () =>
      bounded.read().catch((error: unknown) => {
        const reason = error instanceof InboundAudioReadError ? error.reason : "download_failed";
        throw new Error(`whatsapp ${fields.kind} not read: ${reason}`);
      }),
    mediaType,
    ...(filename !== undefined ? { filename } : {}),
    ...(size !== undefined ? { size } : {}),
  };
}
