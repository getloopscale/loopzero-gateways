import type {
  BasePlatformAdapter,
  ChecklistOutcome,
  GatewayContext,
  GatewayHandler,
  MessageEvent,
  ProgressChecklist,
} from "loopzero-gateway";
import { type ChannelRendering, channelRendering, maskSecrets } from "loopzero-gateway";
import {
  type AgentOutputEvent,
  ChatPresenter,
  fromSdkMessage,
  type SdkMessage,
} from "loopzero-presenter";

import { AgentTurnError } from "./errors.js";
import { messageFor } from "./inbound-images.js";
import { createReplyPreview, type ReplyPreview } from "./reply-preview.js";
import type { TurnAgent, TurnRun, TurnUsage } from "./run-agent-text.js";
import { createStreamMasker } from "./stream-mask.js";
import { ackReaction } from "./typing.js";

/**
 * An agent for one event, and how to give it back.
 *
 * @public
 */
export interface AgentLease {
  readonly agent: TurnAgent;
  release(): void | Promise<void>;
}

/**
 * What one turn produced, as seen by `decorateReply` and `onTurnEnd`.
 *
 * @public
 */
export interface TurnOutcome {
  /** The masked reply text; for `onTurnEnd` it is what was sent (decorated, or the fallback text). */
  readonly text: string;
  /**
   * True when the turn errored or its reply could not be delivered. A cancelled turn is not a
   * failed one: it reports `cancelled: true` with `failed: false`, unless its `cancelledText`
   * reply was refused.
   */
  readonly failed: boolean;
  /**
   * Present, and true, only in `onTurnEnd` for a turn whose run reported `status: "cancelled"`
   * (for example after `run.cancel()` from a `/stop` command). Such a turn sends no answer and
   * no `errorText`, and throws no `AgentTurnError`.
   */
  readonly cancelled?: true;
  /** The SDK error code of a failed turn, when there is one. */
  readonly code?: string;
  /** Token usage reported by the run; undefined when the run reports none or never started. */
  readonly usage?: TurnUsage;
}

/**
 * The turn in flight, handed to `onTurnStart` so a second message can reach it.
 *
 * @public
 */
export interface RunningTurn {
  readonly agent: TurnAgent;
  readonly run: TurnRun;
}

/**
 * How `createAgentHandler` finds its agent and what it sends besides the answer.
 *
 * @public
 */
export interface AgentHandlerOptions {
  /**
   * The agent for this event's session (e.g. from SessionRouter + the SDK registry). `context` is the
   * one the runner gave the handler, for a tool that answers the conversation itself, such as
   * `renderCardTool({ reply: context.reply })`.
   */
  agentFor(event: MessageEvent, context: GatewayContext): Promise<AgentLease>;
  /** Prompt from the event. Default: event.text. */
  prompt?(event: MessageEvent): string;
  /**
   * Whether the images an event carries are read and sent with the prompt. Default: `true`. Set
   * `false` for a model that takes no image input; the images are then not downloaded.
   */
  readImages?: boolean;
  /** React to the inbound message when the turn starts. Typing is the runner's job. */
  ackEmoji?: string;
  /**
   * The runner's adapters. Used to send the ack reaction on `loopzero-gateway` 0.20.x, whose
   * context has no `react`. With neither, the reaction is skipped (logged once) and the turn
   * still replies.
   */
  adapters?: ReadonlyArray<BasePlatformAdapter>;
  /** Called with each progress line; return a line to send, or undefined to skip. Default: none sent. */
  progress?(output: AgentOutputEvent): string | undefined;
  /**
   * Show the turn's progress as one list edited in place (`ctx.checklist`) instead of a message
   * per line: each line becomes a step, the one before it is marked done, and the list ends done,
   * failed or cancelled with the turn, before the answer is sent as its own message. Lines come
   * from `progress`; without it, each tool call is a step named after the tool. On an adapter
   * that cannot edit, or a context without `checklist`, no progress is shown. `true` uses the
   * defaults; an object sets the list's `title` and `showAfterMs` (how long a turn runs before the
   * list appears, so a quick answer comes alone). Default: off.
   */
  progressChecklist?: boolean | { readonly title?: string; readonly showAfterMs?: number };
  /** Exact values masked out of every reply and progress line. */
  secrets?: ReadonlyArray<string>;
  /**
   * Called with the final masked answer (or `noAnswerText`) of a successful turn; the returned
   * text, masked again, is sent in the same single reply. Throwing sends the undecorated reply.
   */
  decorateReply?(reply: string, outcome: TurnOutcome): string | Promise<string>;
  /**
   * Called once per turn, after the reply attempt, with the final text, `failed` and the usage.
   * Best effort: a throw here never changes the reply or the turn's error.
   */
  onTurnEnd?(event: MessageEvent, outcome: TurnOutcome): void | Promise<void>;
  /**
   * Called when the run has started, so the app can keep it under its own session key
   * (e.g. `router.sessionKey(event)`) and steer or cancel it from a later message. The returned
   * function, if any, runs when the turn ends: unregister there, comparing identity, because a
   * later turn on the same session may have replaced your entry.
   *
   * A throw here fails the turn: the run is cancelled (the app could not register it, so nothing
   * could stop it), `errorText` is sent, and `AgentTurnError` with code `turn_start_failed` is
   * thrown with the hook's error as its `cause`.
   */
  onTurnStart?(event: MessageEvent, turn: RunningTurn): (() => void) | undefined;
  noAnswerText?: string;
  errorText?: string;
  /**
   * The reply for a turn whose run was cancelled. Default: none, so a stopped turn sends nothing
   * and the command that stopped it confirms the stop. An empty or blank value also sends nothing.
   */
  cancelledText?: string;
  sendOptions?: Record<string, unknown>;
  /**
   * Show the answer while the model writes it: the first paragraphs are sent as one message, which
   * is edited as more arrive and ends as the reply, `decorateReply` included. Needs the SDK's
   * `onDelta` updates and an adapter that declares `streamingPreview` (Telegram, Slack, Discord);
   * elsewhere the reply is sent once, as without it. Only whole paragraphs are shown, so a
   * rendering's `translate` never sees half a marker. When the final text does not continue what
   * was shown (a `decorateReply` that rewrites the start, say), the preview stays as it is and the
   * reply is sent whole after it. A failed or cancelled turn leaves its preview as it stood.
   * Default: `false`.
   */
  streamReply?: boolean;
  /**
   * How a reply is rendered on a platform `loopzero-gateway` does not know, keyed by platform
   * name: an adapter registered through `PlatformEventRegistry`, for example. A platform that is
   * neither built in nor named here fails the turn with `channelRendering`'s RangeError, so a
   * reply is never sent in a format nobody chose. An entry for a built-in platform replaces its
   * rendering.
   */
  renderings?: Readonly<Record<string, ChannelRendering>>;
}

/** The app's rendering for `platform` when it declared one, else the gateway's own. */
function renderingFor(
  platform: string,
  renderings: Readonly<Record<string, ChannelRendering>> | undefined,
): ChannelRendering {
  if (renderings !== undefined && Object.hasOwn(renderings, platform)) {
    return renderings[platform] as ChannelRendering;
  }
  return channelRendering(platform as MessageEvent["platform"]);
}

const DEFAULT_NO_ANSWER = "I could not come up with an answer to that.";
const DEFAULT_ERROR = "Something went wrong while answering. Please try again.";
const NO_CODE = "no error code";
/** Fixed codes: an exception's own name or message may carry the prompt, so it is never copied. */
const REPLY_REFUSED = "reply_refused";
const UNEXPECTED = "unexpected_error";
const TURN_START_FAILED = "turn_start_failed";

/** The list of a turn's progress, and the step now running in it. */
interface ChecklistState {
  readonly list: ProgressChecklist;
  running: string | undefined;
}

interface TurnState {
  checklist: ChecklistState | undefined;
  text: string;
  failed: boolean;
  cancelled: boolean;
  code: string | undefined;
  usage: TurnUsage | undefined;
  preview: ReplyPreview | undefined;
}

/** A configured fallback that renders to nothing would send no reply, so it yields the default. */
function nonEmpty(configured: string | undefined, fallback: string): string {
  return configured === undefined || configured.trim() === "" ? fallback : configured;
}

async function bestEffort(task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch {
    /* best effort */
  }
}

/** The step a progress event adds to the checklist: the app's line, else the tool's name. */
function stepLabel(options: AgentHandlerOptions, output: AgentOutputEvent): string | undefined {
  if (options.progress !== undefined) return options.progress(output);
  return output.type === "tool-call" ? output.name : undefined;
}

/** The checklist of this turn, started on its first step; undefined when there is none to show. */
function checklistOf(
  options: AgentHandlerOptions,
  ctx: GatewayContext,
  state: TurnState,
): ChecklistState | undefined {
  if (state.checklist !== undefined) return state.checklist;
  const config = options.progressChecklist;
  if (config === undefined || config === false || typeof ctx.checklist !== "function") {
    return undefined;
  }
  const opts = config === true ? {} : config;
  state.checklist = { list: ctx.checklist(opts), running: undefined };
  return state.checklist;
}

/** Marks the running step done and adds the new one as running. */
async function stepProgress(
  options: AgentHandlerOptions,
  ctx: GatewayContext,
  output: AgentOutputEvent,
  state: TurnState,
): Promise<void> {
  await bestEffort(async () => {
    const label = stepLabel(options, output);
    if (label === undefined || label.trim() === "") return;
    const checklist = checklistOf(options, ctx, state);
    if (checklist === undefined) return;
    if (checklist.running !== undefined) checklist.list.set(checklist.running, "done");
    checklist.running = checklist.list.add(maskSecrets(label, options.secrets ?? []), "running");
  });
}

/** How the turn ended, for its checklist. */
function checklistOutcome(state: TurnState): ChecklistOutcome {
  if (state.cancelled) return "cancelled";
  return state.failed ? "failed" : "done";
}

/** Ends the turn's checklist, when it has one, before the answer is sent. */
async function endChecklist(state: TurnState, outcome: ChecklistOutcome): Promise<void> {
  const list = state.checklist?.list;
  if (list === undefined || list.isFinished) return;
  await bestEffort(() => list.finish(outcome));
}

async function sendProgress(
  options: AgentHandlerOptions,
  ctx: GatewayContext,
  output: AgentOutputEvent,
  state: TurnState,
): Promise<void> {
  if (options.progressChecklist !== undefined && options.progressChecklist !== false) {
    await stepProgress(options, ctx, output, state);
    return;
  }
  if (options.progress === undefined) return;
  await bestEffort(async () => {
    const line = options.progress?.(output);
    if (line === undefined || line === "") return;
    await ctx.reply(maskSecrets(line, options.secrets ?? []), { format: "plain" });
  });
}

async function consumeOutput(
  options: AgentHandlerOptions,
  ctx: GatewayContext,
  masker: { push(chunk: string): string },
  output: AgentOutputEvent,
  state: TurnState,
): Promise<void> {
  if (output.type === "text") {
    state.text += masker.push(output.text);
  } else if (output.type === "error") {
    if (!state.failed) state.code = output.code;
    state.failed = true;
  } else {
    await sendProgress(options, ctx, output, state);
  }
}

async function consume(
  options: AgentHandlerOptions,
  ctx: GatewayContext,
  stream: AsyncIterable<{ readonly type: string }>,
  state: TurnState,
): Promise<void> {
  const masker = createStreamMasker(options.secrets ?? []);
  for await (const message of stream) {
    for (const output of fromSdkMessage(message as SdkMessage) as AgentOutputEvent[]) {
      await consumeOutput(options, ctx, masker, output, state);
    }
  }
  state.text += masker.flush();
}

async function replyOnce(
  ctx: GatewayContext,
  event: MessageEvent,
  text: string,
  secrets: ReadonlyArray<string>,
  renderings: AgentHandlerOptions["renderings"],
): Promise<void> {
  const presenter = new ChatPresenter({
    channel: event.channel,
    ...renderingFor(event.platform, renderings),
  });
  presenter.present({ type: "text", text: maskSecrets(text, secrets) });
  for (const message of presenter.present({ type: "finish" })) {
    const sent = await ctx.reply(maskSecrets(message.text, secrets), {
      ...(message.format !== undefined ? { format: message.format } : {}),
    });
    if (sent?.ok === false) throw new AgentTurnError(event.platform, REPLY_REFUSED);
  }
}

/**
 * Hands the running turn to `onTurnStart`. A throw there means the app could not keep the run, so
 * no later message could stop it: the run is cancelled and the turn fails with the hook's error
 * as the cause (with the cancel's own error too, when cancelling also threw).
 */
async function startTurn(
  options: AgentHandlerOptions,
  event: MessageEvent,
  turn: RunningTurn,
): Promise<(() => void) | undefined> {
  try {
    return options.onTurnStart?.(event, turn);
  } catch (hookError) {
    let cause: unknown = hookError;
    try {
      await turn.run.cancel?.();
    } catch (cancelError) {
      cause = new AggregateError(
        [hookError, cancelError],
        "onTurnStart threw, and cancelling the run it was handed threw too",
      );
    }
    throw new AgentTurnError(event.platform, TURN_START_FAILED, { cause });
  }
}

async function runTurn(
  options: AgentHandlerOptions,
  event: MessageEvent,
  ctx: GatewayContext,
  agent: TurnAgent,
): Promise<TurnState> {
  const state: TurnState = {
    checklist: undefined,
    text: "",
    failed: false,
    cancelled: false,
    code: undefined,
    usage: undefined,
    preview: previewFor(options, event, ctx),
  };
  const prompt = options.prompt?.(event) ?? event.text;
  const message = options.readImages === false ? prompt : await messageFor(prompt, event);
  const run = await agent.send(message, {
    ...options.sendOptions,
    ...(state.preview === undefined
      ? {}
      : { onDelta: chainDelta(options.sendOptions, state.preview) }),
    toolResultGuard: { delimit: true },
  });
  const unregister = await startTurn(options, event, { agent, run });
  try {
    await consume(options, ctx, run.stream(), state);
    const outcome = await run.wait();
    state.usage = outcome.usage;
    if (outcome.status === "cancelled") {
      state.cancelled = true;
    } else if (outcome.status === "error" || state.failed) {
      state.code = outcome.error?.code ?? state.code;
      state.failed = true;
    }
  } finally {
    await bestEffort(async () => unregister?.());
  }
  return state;
}

/** The preview of this turn's answer, when the app asked for one and the context can stream. */
function previewFor(
  options: AgentHandlerOptions,
  event: MessageEvent,
  ctx: GatewayContext,
): ReplyPreview | undefined {
  if (options.streamReply !== true || typeof ctx.stream !== "function") return undefined;
  try {
    return createReplyPreview(
      ctx,
      renderingFor(event.platform, options.renderings),
      options.secrets ?? [],
    );
  } catch {
    // A platform with no rendering: the reply path reports it, as it does without a preview.
    return undefined;
  }
}

/** The preview's `onDelta`, after the app's own when `sendOptions` carries one. */
function chainDelta(
  sendOptions: Record<string, unknown> | undefined,
  preview: ReplyPreview,
): ReplyPreview["onDelta"] {
  const own = sendOptions?.onDelta;
  if (typeof own !== "function") return (args) => preview.onDelta(args);
  return (args) => {
    preview.onDelta(args);
    return (own as (value: typeof args) => unknown)(args);
  };
}

interface HandlerResult {
  failure?: string;
  /** The app's own error behind `failure`, passed on as the `AgentTurnError` cause. */
  cause?: unknown;
  fatal?: unknown;
  cancelled?: true;
  text?: string;
  usage?: TurnUsage;
}

/** A turn-start failure keeps its code and the app's error; anything else is unexpected. */
function failureOf(error: unknown): HandlerResult {
  if (error instanceof AgentTurnError && error.code === TURN_START_FAILED) {
    return { failure: TURN_START_FAILED, cause: error.cause };
  }
  return { failure: UNEXPECTED };
}

/**
 * Turns an SDK agent into a `GatewayHandler`: one agent turn per message, exactly one reply
 * (the answer, `noAnswerText` when empty, or `errorText` when the turn failed), after which a
 * failed turn throws `AgentTurnError` so the runner fires `on_error`. A cancelled turn is not a
 * failure: it replies only `cancelledText`, when set, and throws nothing. The lease is always
 * released. The handler starts no typing indicator; `GatewayRunner` does.
 *
 * @public
 */
export function createAgentHandler(options: AgentHandlerOptions): GatewayHandler {
  const secrets = options.secrets ?? [];
  return async (event, ctx) => {
    let lease: AgentLease | undefined;
    let outcome: HandlerResult;
    try {
      lease = await options.agentFor(event, ctx);
      outcome = await answer(options, event, ctx, lease.agent);
    } catch (error) {
      outcome = failureOf(error);
    } finally {
      await bestEffort(async () => lease?.release());
    }
    let errorSent: string | undefined;
    if (outcome.fatal === undefined && outcome.failure !== undefined) {
      const text = nonEmpty(options.errorText, DEFAULT_ERROR);
      errorSent = text;
      await bestEffort(() => replyOnce(ctx, event, text, secrets, options.renderings));
    }
    await endTurn(options, event, outcome, errorSent);
    const thrown = errorOf(event, outcome);
    if (thrown !== undefined) throw thrown.error;
  };
}

/** What the handler throws for a turn's result: the delivery error, or the turn's failure. */
function errorOf(event: MessageEvent, result: HandlerResult): { error: unknown } | undefined {
  if ("fatal" in result) return { error: result.fatal };
  if (result.failure === undefined) return undefined;
  const options = "cause" in result ? { cause: result.cause } : undefined;
  return { error: new AgentTurnError(event.platform, result.failure, options) };
}

/** Reports the turn once; a throwing hook never changes the reply or the error. */
async function endTurn(
  options: AgentHandlerOptions,
  event: MessageEvent,
  result: HandlerResult,
  errorSent: string | undefined,
): Promise<void> {
  const { failure, usage } = result;
  const outcome: TurnOutcome = {
    text: maskSecrets(errorSent ?? result.text ?? "", options.secrets ?? []),
    failed: "fatal" in result || failure !== undefined,
    ...(result.cancelled === true ? { cancelled: true } : {}),
    ...(failure !== undefined && failure !== UNEXPECTED ? { code: failure } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };
  await bestEffort(async () => options.onTurnEnd?.(event, outcome));
}

/** The reply text after `decorateReply`; a throw or an empty result keeps the original. */
async function decorate(
  options: AgentHandlerOptions,
  reply: string,
  usage: TurnUsage | undefined,
): Promise<string> {
  if (options.decorateReply === undefined) return reply;
  try {
    const decorated = await options.decorateReply(reply, {
      text: reply,
      failed: false,
      ...(usage !== undefined ? { usage } : {}),
    });
    return typeof decorated === "string" && decorated.trim() !== "" ? decorated : reply;
  } catch {
    return reply;
  }
}

/**
 * A cancelled turn drops its partial answer and sends `cancelledText` when the app set one. A
 * refused `cancelledText` is returned as `fatal`, like a refused answer.
 */
async function replyCancelled(
  options: AgentHandlerOptions,
  event: MessageEvent,
  ctx: GatewayContext,
  base: { usage?: TurnUsage },
): Promise<HandlerResult> {
  const text = options.cancelledText;
  if (text === undefined || text.trim() === "") return { cancelled: true, text: "", ...base };
  try {
    await replyOnce(ctx, event, text, options.secrets ?? [], options.renderings);
  } catch (error) {
    return { cancelled: true, fatal: error, text, ...base };
  }
  return { cancelled: true, text, ...base };
}

/** Runs the turn and sends the answer. A failed turn is returned as a `failure` code, unsent. */
async function answer(
  options: AgentHandlerOptions,
  event: MessageEvent,
  ctx: GatewayContext,
  agent: TurnAgent,
): Promise<HandlerResult> {
  await ackReaction(ctx, event, options.ackEmoji, options.adapters);
  const state = await runTurn(options, event, ctx, agent);
  const { usage } = state;
  const base = usage !== undefined ? { usage } : {};
  await endChecklist(state, checklistOutcome(state));
  if (state.cancelled || state.failed) await state.preview?.abandon();
  if (state.cancelled) return replyCancelled(options, event, ctx, base);
  if (state.failed) return { failure: state.code ?? NO_CODE, text: state.text, ...base };
  const answered =
    state.text.trim() === "" ? nonEmpty(options.noAnswerText, DEFAULT_NO_ANSWER) : state.text;
  const reply = await decorate(options, answered, usage);
  try {
    await deliver(options, event, ctx, state.preview, reply);
  } catch (error) {
    return { fatal: error, text: reply, ...base };
  }
  return { text: reply, ...base };
}

/** Sends the answer: into the streamed message when it continues the preview, else as one reply. */
async function deliver(
  options: AgentHandlerOptions,
  event: MessageEvent,
  ctx: GatewayContext,
  preview: ReplyPreview | undefined,
  reply: string,
): Promise<void> {
  if (preview !== undefined && (await finishPreview(preview, reply, event))) return;
  await replyOnce(ctx, event, reply, options.secrets ?? [], options.renderings);
}

/** Ends the preview on `reply`; a refused final request is the same failure as a refused reply. */
async function finishPreview(
  preview: ReplyPreview,
  reply: string,
  event: MessageEvent,
): Promise<boolean> {
  try {
    return await preview.finishWith(reply);
  } catch {
    throw new AgentTurnError(event.platform, REPLY_REFUSED);
  }
}
