/**
 * IPC protocol between adapter and `whatsapp-web.js` subprocess bridge.
 *
 * Wire: stdin/stdout JSON-lines (each message terminated by `\n`).
 *
 * @internal
 */

/**
 * Sentinel runtime export — see `backend-types.ts` for rationale.
 *
 * @knipignore
 */
export const __ipcMarker: unique symbol = Symbol("ipc");

/** Commands the adapter sends to the bridge. */
export type IpcCommand =
  | { readonly cmd: "send"; readonly msgId: string; readonly to: string; readonly text: string }
  | {
      /**
       * Download the media of the inbound message `wamid` and answer with a `media` event naming
       * `requestId` (row H-2). Sent only when `audio.read()` is called. The bridge refuses media
       * larger than `maxBytes` with `too_large` instead of writing it to stdout.
       */
      readonly cmd: "download_media";
      readonly requestId: string;
      readonly wamid: string;
      readonly maxBytes: number;
    }
  | { readonly cmd: "shutdown" };

/**
 * What the bridge reports about the audio of an inbound voice note (`ptt`) or audio file
 * (`audio`), before anything is downloaded. Each field is left out when whatsapp-web.js has none.
 */
export interface IpcAudioFields {
  /** The media type WhatsApp recorded, such as `audio/ogg; codecs=opus`. */
  readonly mimetype?: string;
  /** The size in bytes. */
  readonly size?: number;
  /** The length in seconds. */
  readonly seconds?: number;
  /** Whether it is a voice note (`ptt`) rather than an audio file. */
  readonly voice?: boolean;
}

/** Events the bridge emits to the adapter. */
export type IpcEvent =
  | { readonly event: "ready"; readonly botPhone: string }
  | {
      readonly event: "message";
      readonly msgId: string;
      readonly from: string;
      readonly body: string;
      readonly isGroup: boolean;
      readonly chatId: string;
      readonly contactName?: string;
      readonly timestamp: number;
      /** Present when the message is a voice note or an audio file with media to download. */
      readonly audio?: IpcAudioFields;
    }
  | {
      /** The answer to a `download_media` command: the bytes in base64, or a reason code. */
      readonly event: "media";
      readonly requestId: string;
      readonly ok: true;
      readonly data: string;
    }
  | {
      readonly event: "media";
      readonly requestId: string;
      readonly ok: false;
      /** A reason code such as `message_not_found`, `media_unavailable` or `too_large`. */
      readonly code: string;
    }
  | {
      readonly event: "send_ack";
      readonly msgId: string;
      readonly success: boolean;
      readonly wamid?: string;
      readonly error?: string;
    }
  | {
      readonly event: "status";
      readonly msgId: string;
      readonly status: "sent" | "delivered" | "read" | "failed";
      readonly recipient: string;
      readonly timestamp: number;
    }
  | {
      readonly event: "error";
      readonly message: string;
      /**
       * Machine-readable cause, when the bridge could name one. Absent on older bridges and
       * on failures it cannot classify, which is why every consumer must tolerate it being
       * undefined rather than switching exhaustively.
       */
      readonly code?: string;
    };

/** Parse one JSON-line. Returns null on malformed. */
export function parseEvent(line: string): IpcEvent | null {
  if (line.length === 0) return null;
  try {
    const parsed = JSON.parse(line) as unknown;
    if (parsed === null || typeof parsed !== "object") return null;
    if (typeof (parsed as { event?: unknown }).event !== "string") return null;
    return parsed as IpcEvent;
  } catch {
    return null;
  }
}

/** Format an outbound command as JSON + newline. */
export function formatCommand(cmd: IpcCommand): string {
  return `${JSON.stringify(cmd)}\n`;
}

/**
 * Line buffer — accumulates stdout chunks until `\n` boundaries, yields
 * complete lines. Addresses EC-11 (chunked stdout across multiple reads).
 */
export class LineBuffer {
  private buffer = "";

  push(chunk: string): string[] {
    this.buffer += chunk;
    const out: string[] = [];
    let idx = this.buffer.indexOf("\n");
    while (idx !== -1) {
      out.push(this.buffer.slice(0, idx));
      this.buffer = this.buffer.slice(idx + 1);
      idx = this.buffer.indexOf("\n");
    }
    return out;
  }

  /** Test seam — current pending bytes. */
  get pending(): string {
    return this.buffer;
  }
}
