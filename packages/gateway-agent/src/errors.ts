/**
 * A turn that failed. Carries the platform and the SDK error code only: never the prompt, the
 * answer or an error message from the model.
 *
 * @public
 */
export class AgentTurnError extends Error {
  readonly platform: string;
  readonly code: string;

  /**
   * @param options - `cause` is set only for an error the app's own code raised (an
   *   `onTurnStart` that threw), never for an error from the model or the SDK.
   */
  constructor(platform: string, code: string, options?: { readonly cause?: unknown }) {
    super(`agent turn failed on ${platform}: ${code}`, options);
    this.name = "AgentTurnError";
    this.platform = platform;
    this.code = code;
  }
}
