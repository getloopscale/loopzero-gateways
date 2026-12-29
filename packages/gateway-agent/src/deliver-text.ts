import type { BasePlatformAdapter, ChannelRendering } from "loopzero-gateway";
import { channelRendering } from "loopzero-gateway";
import { ChatPresenter } from "loopzero-presenter";

/**
 * Renders `text` for the adapter's platform and sends it. `rendering` is required for a platform
 * `loopzero-gateway` does not know, and replaces the built-in one when given. Resolves `undefined` on success, or a
 * short failure code: the adapter's refusal code, or the thrown error's name. Never a message
 * or an id. `options.replyTo` is the id of the message this answers (`inboundMessageId(event)`); the
 * first message sent carries it, and a platform that can quote shows it above the answer.
 *
 * @public
 */
export async function deliverText(
  adapter: BasePlatformAdapter,
  channelId: string,
  text: string,
  channelType: "dm" | "group" = "dm",
  rendering?: ChannelRendering,
  options?: { readonly replyTo?: string },
): Promise<string | undefined> {
  try {
    const presenter = new ChatPresenter({
      channel: { id: channelId, type: channelType },
      ...(rendering ?? channelRendering(adapter.platform)),
    });
    presenter.present({ type: "text", text });
    let replyTo = options?.replyTo;
    for (const message of presenter.present({ type: "finish" })) {
      const result = await adapter.sendMessage(
        replyTo === undefined ? message : { ...message, replyTo },
      );
      replyTo = undefined;
      if (!result.ok) return result.error?.code ?? "send failed";
    }
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.name : "unknown error";
  }
}
