import type { ChannelRendering, GatewayContext, StreamingReply } from "loopzero-gateway";
import { maskSecrets } from "loopzero-gateway";

import { createStreamMasker } from "./stream-mask.js";

/**
 * The answer of one turn shown while the model writes it, through `ctx.stream()`.
 *
 * Text arrives as the SDK's `text-delta` updates. The rendering's `translate` reads a whole text,
 * so only complete paragraphs are shown: a marker such as `**bold**` is never shown half
 * translated. What is shown only grows; each paragraph, once shown, stays as it is.
 */
export interface ReplyPreview {
  /** The `onDelta` handler to pass to `agent.send`. */
  onDelta(args: { readonly update: { readonly type: string; readonly text?: string } }): void;
  /**
   * Ends the preview on `reply`, the final answer. Resolves `true` when the streamed message now
   * holds it, and `false` when the caller must send it: nothing was previewed, or `reply` does not
   * continue what was shown (the preview is then finished as it stands). Rejects when the platform
   * refused the final request.
   */
  finishWith(reply: string): Promise<boolean>;
  /** Ends the preview as it stands, for a turn that failed or was cancelled. Never throws. */
  abandon(): Promise<void>;
}

/** Paragraphs are separated by a blank line; the text after the last one may still change. */
const PARAGRAPH_BREAK = "\n\n";

export function createReplyPreview(
  ctx: GatewayContext,
  rendering: ChannelRendering,
  secrets: ReadonlyArray<string>,
): ReplyPreview {
  const masker = createStreamMasker(secrets);
  let received = "";
  let shown = "";
  let stream: StreamingReply | undefined;

  const show = (translated: string): void => {
    if (translated.length <= shown.length || !translated.startsWith(shown)) return;
    stream ??= ctx.stream({ format: rendering.format });
    stream.append(translated.slice(shown.length));
    shown = translated;
  };

  return {
    onDelta({ update }) {
      if (update.type !== "text-delta" || update.text === undefined || update.text === "") return;
      received += masker.push(update.text);
      const cut = received.lastIndexOf(PARAGRAPH_BREAK);
      if (cut > 0) show(rendering.translate(received.slice(0, cut)));
    },
    async finishWith(reply) {
      if (stream === undefined) return false;
      const final = rendering.translate(maskSecrets(reply, secrets));
      const continues = final.startsWith(shown);
      if (continues && final.length > shown.length) stream.append(final.slice(shown.length));
      const sent = await stream.finish();
      if (!sent.ok && continues) throw new Error(sent.error?.code ?? "reply_refused");
      return continues;
    },
    async abandon() {
      if (stream === undefined || stream.isFinished) return;
      try {
        await stream.finish();
      } catch {
        /* the turn's own reply or error says what happened */
      }
    },
  };
}
