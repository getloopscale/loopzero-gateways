/**
 * `ProgressChecklist` — the steps of a long task, shown as one message edited in place.
 *
 * A task an agent works on for a while (read three sources, write a summary, post it) is shown as
 * a list of steps, each pending, running, done, failed or skipped. The list is one message: the
 * first state is sent, and every later state edits that message, no more often than the adapter's
 * `streamingPreview.minUpdateIntervalMs` (or the option, when higher), with only the latest state
 * sent once a request settles. A `rate_limit` refusal delays the next edit by its `retryAfterMs`.
 * `finish()` edits the final state in, with every running step marked done or failed and the
 * buttons taken off.
 *
 * Only an adapter that edits shows a list. On any other adapter nothing is sent: a new message per
 * step would flood the chat, and the answer that follows says what was done.
 *
 * @public
 */

import type {
  BasePlatformAdapter,
  OutboundButtonRows,
  OutboundMessage,
  SendError,
  SendResult,
} from "../adapter/base.js";
import { reportDiagnostic } from "../diagnostics.js";
import { GatewayConfigurationError } from "../errors/config-error.js";
import { GatewayLifecycleError } from "../errors/lifecycle-error.js";

/** Where one step of a {@link ProgressChecklist} stands. */
export type ChecklistStepState = "pending" | "running" | "done" | "failed" | "skipped";

/** One step as it is shown. */
export interface ChecklistStep {
  readonly id: string;
  readonly label: string;
  readonly state: ChecklistStepState;
}

/** Options for {@link ProgressChecklist}. */
export interface ProgressChecklistOptions {
  /** Where the list goes. */
  readonly channel: OutboundMessage["channel"];
  /** A first line above the steps, such as what the task is. */
  readonly title?: string;
  /** Reply target of the first message, such as the message that asked for the task. */
  readonly replyTo?: string;
  /** Buttons shown under the list while the task runs (a Stop button, say); `finish()` takes them off. */
  readonly buttons?: OutboundButtonRows;
  /**
   * How long the task runs before the list is shown, in milliseconds. A task that finishes sooner
   * sends nothing, so a quick answer is not preceded by a list. Default 0.
   */
  readonly showAfterMs?: number;
  /** Least time between two requests. It can only raise the adapter's own interval. */
  readonly minUpdateIntervalMs?: number;
  /**
   * The longest the list may be, in characters. When the steps do not fit, the oldest finished
   * ones are folded into one line ("✅ 5 steps done"). Default: the adapter's preview size, else
   * 4000.
   */
  readonly maxChars?: number;
  /**
   * The longest wait, in milliseconds, that `finish()` honours when the platform answers the final
   * edit with `rate_limit`; it is retried once after it. Default 10_000.
   */
  readonly maxRetryAfterMs?: number;
}

/**
 * How a task ended, for {@link ProgressChecklist.finish}: its running steps become `done`,
 * `failed`, or, for a task someone stopped, `skipped`.
 */
export type ChecklistOutcome = "done" | "failed" | "cancelled";

const RUNNING_ENDS_AS: Readonly<Record<ChecklistOutcome, ChecklistStepState>> = {
  done: "done",
  failed: "failed",
  cancelled: "skipped",
};

const MARKS: Readonly<Record<ChecklistStepState, string>> = {
  pending: "▫️",
  running: "⏳",
  done: "✅",
  failed: "❌",
  skipped: "➖",
};

const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_MAX_CHARS = 4000;
const DEFAULT_MAX_RETRY_AFTER_MS = 10_000;

function wait(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

function assertNonNegativeInteger(name: string, value: number | undefined): void {
  if (value === undefined || (Number.isInteger(value) && value >= 0)) return;
  throw new GatewayConfigurationError("gateway", {
    code: "invalid_checklist_option",
    message: `ProgressChecklist: ${name} must be a non-negative integer, received ${value}`,
  });
}

function line(step: ChecklistStep): string {
  return `${MARKS[step.state]} ${step.label}`;
}

/** The step lines, with the first `folded` done steps left out and counted on one line. */
function composeChecklist(
  steps: ReadonlyArray<ChecklistStep>,
  head: ReadonlyArray<string>,
  folded: number,
): string {
  const doneIds = new Set(
    steps
      .filter((s) => s.state === "done")
      .slice(0, folded)
      .map((s) => s.id),
  );
  const lines = steps.filter((s) => !doneIds.has(s.id)).map(line);
  const noun = folded === 1 ? "step" : "steps";
  const fold = folded === 0 ? [] : [`${MARKS.done} ${folded} ${noun} done`];
  return [...head, ...fold, ...lines].join("\n");
}

/**
 * The list as text: the title, then a line per step. When it is longer than `maxChars`, the oldest
 * done steps are folded into one count line, as many as it takes.
 *
 * @public
 */
export function renderChecklist(
  steps: ReadonlyArray<ChecklistStep>,
  title: string | undefined,
  maxChars: number,
): string {
  const head = title === undefined || title.trim() === "" ? [] : [title];
  const done = steps.filter((s) => s.state === "done").length;
  let text = composeChecklist(steps, head, 0);
  for (let folded = 1; text.length > maxChars && folded <= done; folded += 1) {
    text = composeChecklist(steps, head, folded);
  }
  return text;
}

/**
 * The steps of one task, shown as one message edited in place. Call {@link add} and {@link set} as
 * the task moves, then {@link finish} once.
 *
 * Requests never overlap and are paced: state changes that arrive while one is in flight, or
 * before the interval has passed, are sent together as the latest state. A refusal other than
 * `rate_limit` stops the list (reported once on stderr); the task itself is not affected.
 *
 * @public
 */
export class ProgressChecklist {
  private readonly steps: ChecklistStep[] = [];
  private readonly live: boolean;
  private readonly intervalMs: number;
  private readonly maxChars: number;
  private readonly maxRetryAfterMs: number;
  private readonly createdAt = Date.now();
  private id: string | undefined;
  private shown: string | undefined;
  private showing: boolean;
  private finished = false;
  private nextStep = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flushing: Promise<void> | undefined;
  private dirty = false;
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private notBefore = 0;

  /**
   * @throws {GatewayConfigurationError} `invalid_checklist_option` when a number option is not a
   * non-negative integer.
   */
  constructor(
    private readonly adapter: BasePlatformAdapter,
    private readonly options: ProgressChecklistOptions,
  ) {
    assertNonNegativeInteger("showAfterMs", options.showAfterMs);
    assertNonNegativeInteger("minUpdateIntervalMs", options.minUpdateIntervalMs);
    assertNonNegativeInteger("maxChars", options.maxChars);
    assertNonNegativeInteger("maxRetryAfterMs", options.maxRetryAfterMs);
    const preview = adapter.supportsEdit ? adapter.streamingPreview : undefined;
    this.live = adapter.supportsEdit;
    this.showing = this.live;
    this.intervalMs = Math.max(
      preview?.minUpdateIntervalMs ?? DEFAULT_INTERVAL_MS,
      options.minUpdateIntervalMs ?? 0,
    );
    this.maxChars = options.maxChars ?? preview?.maxCharsPerMessage("plain") ?? DEFAULT_MAX_CHARS;
    this.maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
  }

  /** Whether this list is shown at all: false on an adapter that cannot edit. */
  get isLive(): boolean {
    return this.live;
  }

  /** Whether `finish()` has been called. */
  get isFinished(): boolean {
    return this.finished;
  }

  /** The id of the list's message, once it was sent. */
  get messageId(): string | undefined {
    return this.id;
  }

  /** The steps as they stand. */
  get items(): ReadonlyArray<ChecklistStep> {
    return [...this.steps];
  }

  /**
   * Add a step at the end and return its id.
   *
   * @throws {GatewayLifecycleError} `checklist_finished` after `finish()`.
   */
  add(label: string, state: ChecklistStepState = "pending"): string {
    this.assertOpen("add");
    this.nextStep += 1;
    const id = `s${this.nextStep}`;
    this.steps.push({ id, label, state });
    this.schedule();
    return id;
  }

  /**
   * Move a step to `state`, and change its label when one is given.
   *
   * @throws {GatewayLifecycleError} `checklist_finished` after `finish()`.
   * @throws {RangeError} for an id this list did not return.
   */
  set(id: string, state: ChecklistStepState, label?: string): void {
    this.assertOpen("set");
    const at = this.steps.findIndex((s) => s.id === id);
    if (at < 0) throw new RangeError(`ProgressChecklist.set(): no step with id "${id}"`);
    const step = this.steps[at] as ChecklistStep;
    this.steps[at] = { id, label: label ?? step.label, state };
    this.schedule();
  }

  /**
   * Show the final state: every running step becomes done (or failed, when the task failed), and
   * the buttons are taken off. Resolves `ok` with the message id, or with no id when nothing was
   * shown (the task ended before `showAfterMs`, or the adapter cannot edit).
   *
   * @throws {GatewayLifecycleError} `checklist_finished` when called a second time.
   */
  async finish(outcome: ChecklistOutcome): Promise<SendResult> {
    this.assertOpen("finish");
    this.finished = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    await this.flushing;
    for (const [at, step] of this.steps.entries()) {
      if (step.state === "running") {
        this.steps[at] = { ...step, state: RUNNING_ENDS_AS[outcome] };
      }
    }
    const id = this.id;
    if (id === undefined) return { ok: true };
    const text = this.render();
    if (text === this.shown && this.options.buttons === undefined)
      return { ok: true, messageId: id };
    return this.finalEdit(id, text);
  }

  private assertOpen(call: string): void {
    if (!this.finished) return;
    throw new GatewayLifecycleError({
      code: "checklist_finished",
      message: `ProgressChecklist.${call}(): the list was already finished; start a new ProgressChecklist for another task.`,
    });
  }

  private render(): string {
    return renderChecklist(this.steps, this.options.title, this.maxChars);
  }

  private outbound(text: string, withButtons: boolean): OutboundMessage {
    const { buttons, replyTo } = this.options;
    return {
      channel: this.options.channel,
      text,
      ...(replyTo !== undefined && this.id === undefined ? { replyTo } : {}),
      ...(withButtons && buttons !== undefined ? { buttons } : {}),
    };
  }

  private schedule(): void {
    if (!this.showing || this.finished || this.steps.length === 0) return;
    if (this.flushing !== undefined) {
      this.dirty = true;
      return;
    }
    if (this.timer !== undefined) return;
    const now = Date.now();
    const due = this.id === undefined ? this.createdAt + (this.options.showAfterMs ?? 0) : 0;
    const delay = Math.max(
      0,
      this.lastRequestAt + this.intervalMs - now,
      this.notBefore - now,
      due - now,
    );
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.startFlush();
    }, delay);
  }

  private startFlush(): void {
    const run = this.flush().catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      this.stopShowing(`adapter threw: ${message}`);
    });
    this.flushing = run.finally(() => {
      this.flushing = undefined;
      if (this.dirty) {
        this.dirty = false;
        this.schedule();
      }
    });
  }

  private async flush(): Promise<void> {
    const text = this.render();
    if (text === this.shown) return;
    const id = this.id;
    const result = await this.request(() =>
      id === undefined
        ? this.adapter.sendMessage(this.outbound(text, true))
        : this.adapter.editMessage(id, this.outbound(text, true)),
    );
    if (!result.ok) {
      this.onRefused(result.error);
      return;
    }
    if (id === undefined) {
      if (result.messageId === undefined) {
        this.stopShowing("the adapter sent the list without returning a message id to edit");
        return;
      }
      this.id = result.messageId;
    }
    this.shown = text;
  }

  private async request(call: () => Promise<SendResult>): Promise<SendResult> {
    try {
      return await call();
    } finally {
      this.lastRequestAt = Date.now();
    }
  }

  private onRefused(error: SendError | undefined): void {
    if (error?.code === "rate_limit") {
      this.notBefore = Date.now() + (error.retryAfterMs ?? this.intervalMs);
      this.dirty = true;
      return;
    }
    this.stopShowing(`${error?.code ?? "unknown"}: ${error?.message ?? "no message"}`);
  }

  private stopShowing(reason: string): void {
    if (!this.showing) return;
    this.showing = false;
    reportDiagnostic("gateway", `${this.adapter.platform} progress checklist stopped (${reason})`);
  }

  /** The final edit, paced, and retried once after a short enough `rate_limit`. */
  private async finalEdit(id: string, text: string): Promise<SendResult> {
    const call = () => this.adapter.editMessage(id, this.outbound(text, false));
    const now = Date.now();
    await wait(Math.max(this.lastRequestAt + this.intervalMs - now, this.notBefore - now));
    const result = await this.request(call);
    const retryAfter = result.error?.retryAfterMs;
    if (result.error?.code !== "rate_limit" || retryAfter === undefined) {
      return result.ok ? { ok: true, messageId: id } : result;
    }
    if (retryAfter > this.maxRetryAfterMs) return result;
    await wait(retryAfter);
    const retried = await this.request(call);
    return retried.ok ? { ok: true, messageId: id } : retried;
  }
}
