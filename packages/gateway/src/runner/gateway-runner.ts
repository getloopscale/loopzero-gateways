/**
 * `GatewayRunner` — top-level orchestrator (T1.3, ADR D170+ family).
 *
 * Owns the adapter map, dispatches inbound events through the hook chain,
 * builds a per-event `GatewayContext` whose `reply` auto-routes to the
 * adapter matching `event.platform` (EC-G).
 *
 * **Lifecycle:**
 * - `start()` connects all adapters in parallel and resolves a `StartResult`.
 *   By default (`connectFailure: "rollback"`) partial failure rolls back:
 *   connected adapters get `disconnect()`, then the error rethrows. Under
 *   `connectFailure: "isolate"` the adapters that connected keep running and
 *   the rest are reported in `StartResult.failed`.
 * - `stop()` drains in-flight handlers up to `drainTimeoutMs` (default 10s)
 *   BEFORE disconnecting (EC-E). Idempotent, and terminal: a stopped runner
 *   cannot be restarted, and `start()` on one throws `GatewayLifecycleError`.
 *
 * **Hook chain on inbound:**
 * 1. `firePreInbound({ event })`
 * 2. If `block: true` + `message`: call `ctx.reply(message)` (EC-D), short-circuit.
 * 3. If `block: true` only: short-circuit silently.
 * 4. Otherwise: call user handler.
 * 5. On handler throw: fire `on_error`, log via `redactSecrets` (EC-F).
 *
 * Every reply — the handler's `ctx.reply` and the EC-D auto-reply alike — fires
 * `post_outbound` with the event, the outbound and the adapter's result, once
 * per attempt. The hook observes the delivery; it cannot change what the caller
 * of `reply` receives.
 *
 * @public
 */

import {
  BasePlatformAdapter,
  type OutboundAttachment,
  type OutboundButtonRows,
  type OutboundMessage,
  type SendResult,
} from "../adapter/base.js";
import type { CardSpec } from "../adapter/card.js";
import { attachmentsOf, refuseUnsupportedAttachments } from "../delivery/attachments.js";
import { buttonsOf, refuseUnsupportedButtons } from "../delivery/buttons.js";
import { cardOf, refuseUnsupportedCard } from "../delivery/cards.js";
import {
  ProgressChecklist,
  type ProgressChecklistOptions,
} from "../delivery/progress-checklist.js";
import { StreamingReply, type StreamingReplyOptions } from "../delivery/streaming-reply.js";
import { reportDiagnostic } from "../diagnostics.js";
import { GatewayLifecycleError } from "../errors/lifecycle-error.js";
import { HookExecutor } from "../hooks/executor.js";
import type { GatewayHook, HookDecision } from "../hooks/types.js";
import { maskSecrets, redactSecrets } from "../security/credential-patterns.js";
import { inboundMessageId } from "../types/inbound-message-id.js";
import type { MessageEvent as GatewayMessageEvent, PlatformName } from "../types/message-event.js";
import { ReconnectBackoff } from "./reconnect-backoff.js";

/** Per-event context passed to the user handler. */
export interface GatewayContext {
  /** Send a reply to the originating channel (auto-routed by `event.platform`). */
  reply(
    text: string,
    opts?: {
      format?: "plain" | "markdown" | "html";
      /** Images to send with the text; an empty list is left out (B-674). */
      attachments?: ReadonlyArray<OutboundAttachment>;
      /**
       * Rows of buttons under the text; an empty list is left out. Refused with
       * `buttons_unsupported`, and not sent, when the adapter's `capabilities.buttons` does not
       * cover them (issue #4).
       */
      buttons?: OutboundButtonRows;
      /**
       * A card to show after the text, which may then be empty. Refused with `cards_unsupported`
       * when the adapter shows none, or `invalid_card` when this one cannot be shown (issue #18).
       */
      card?: CardSpec;
    },
  ): Promise<SendResult>;
  /**
   * Start a reply that is written a piece at a time: `append` each piece, then `finish()`. On an
   * adapter that declares `streamingPreview` the reply shows as a message edited while it grows;
   * elsewhere `finish()` sends it once, as `reply` would. `post_outbound` fires once, on `finish()`,
   * with the whole text. A stream the handler leaves unfinished is finished by the runner when the
   * handler settles, whether it returned or threw, unless it holds no text.
   */
  stream(opts?: Pick<StreamingReplyOptions, "format" | "minInitialChars">): StreamingReply;
  /**
   * Start a list of the steps of a long task, shown as one message edited in place and sent as a
   * reply to the triggering message. On an adapter that cannot edit nothing is shown. A list the
   * handler leaves unfinished is finished by the runner when the handler settles: `done` when it
   * returned, `failed` when it threw. Optional so that a context built outside `GatewayRunner`
   * keeps compiling; the runner always provides it.
   */
  checklist?(opts?: Omit<ProgressChecklistOptions, "channel" | "replyTo">): ProgressChecklist;
  /** The triggering event. */
  readonly event: GatewayMessageEvent;
}

/** User-supplied handler. */
export type GatewayHandler = (event: GatewayMessageEvent, ctx: GatewayContext) => Promise<void>;

/** Runner configuration. */
export interface GatewayRunnerOptions {
  readonly adapters: ReadonlyArray<BasePlatformAdapter>;
  readonly handler: GatewayHandler;
  readonly hooks?: ReadonlyArray<GatewayHook>;
  /** Drain timeout for in-flight handlers on stop(). Default 10_000ms (EC-E). */
  readonly drainTimeoutMs?: number;
  /**
   * Prefixes that `runner.command(name, h)` matches on. Default `["/"]`
   * (Telegram-style). Pass `["!"]` for Discord, `["/", "!"]` to accept
   * both. Word-boundary match (EC-A) applies to every prefix.
   *
   * @public
   */
  readonly commandPrefixes?: ReadonlyArray<string>;
  /**
   * What `start()` does when an adapter fails to connect. `"rollback"` (the default) disconnects
   * the adapters that did connect and rethrows: all or nothing. `"isolate"` keeps the adapters that
   * connected, wires inbound only for them, and reports the others in the resolved
   * `StartResult.failed`, so one channel that cannot connect does not stop the healthy ones.
   *
   * @public
   */
  readonly connectFailure?: ConnectFailure;
  /**
   * Retry, in the background, an adapter whose `connect()` threw a transient error under
   * `connectFailure: "isolate"` (network refused, DNS, 5xx), with exponential backoff and a log
   * line per attempt. An adapter that connects on a retry is wired for inbound and joins
   * `connected`. A `connect()` that resolves `false`, or throws a credential error (HTTP 401/403,
   * `M_UNKNOWN_TOKEN`, `M_FORBIDDEN`, "unauthorized"), is terminal: it is reported once and not
   * retried. Off unless set; ignored under `"rollback"`.
   *
   * @public
   */
  readonly reconnect?: ReconnectPolicy;
  /**
   * Under `connectFailure: "isolate"`, give up on one adapter's `connect()` after this many ms. The
   * adapter is reported `timed_out`, counted in `StartResult.failed`, and never wired for inbound:
   * if its `connect()` resolves `true` later, the runner disconnects it. With `reconnect` set it is
   * retried like a transient failure. Ignored under `"rollback"`, as `reconnect` is.
   *
   * @public
   */
  readonly connectTimeoutMs?: number;
  /**
   * Called as each adapter changes state, while `start()` may still be pending. `reason` is
   * redacted. A callback that throws is ignored. Ignored under `"rollback"`.
   *
   * @public
   */
  readonly onAdapterState?: (platform: PlatformName, state: AdapterState, reason?: string) => void;
  /**
   * Exact credential values masked (longest first) in every reason and log line before
   * `redactSecrets` runs.
   *
   * @public
   */
  readonly secrets?: ReadonlyArray<string>;
}

/**
 * Where one adapter stands under `connectFailure: "isolate"`, as reported to
 * `GatewayRunnerOptions.onAdapterState`.
 *
 * @public
 */
export type AdapterState = "connected" | "failed" | "retrying" | "timed_out";

/**
 * Backoff for `GatewayRunnerOptions.reconnect`. The delay before attempt n is
 * `min(initialDelayMs * factor^(n-1), maxDelayMs)`.
 *
 * @public
 */
export interface ReconnectPolicy {
  /** Delay before the first retry. Default 1000ms. */
  readonly initialDelayMs?: number;
  /** Cap on the delay between attempts. Default 60_000ms. */
  readonly maxDelayMs?: number;
  /** Multiplier per attempt. Default 2. */
  readonly factor?: number;
  /** Give up after this many retries. Default: keep trying until `stop()`. */
  readonly maxAttempts?: number;
  /**
   * Treat a `connect()` that resolves `false` like one that throws a transient error: retry it on
   * the same backoff. Default `false`, where `false` is final.
   */
  readonly retryFalse?: boolean;
}

/**
 * How `GatewayRunner.start()` treats an adapter that fails to connect: `"rollback"` (all or
 * nothing, the default) or `"isolate"` (keep the ones that connected).
 *
 * @public
 */
export type ConnectFailure = "rollback" | "isolate";

/**
 * What `GatewayRunner.start()` connected. Under `"rollback"` `failed` is always empty, because a
 * failure rejects instead; under `"isolate"` it names each adapter that did not connect and why,
 * with any credential in the reason redacted.
 *
 * @public
 */
export interface StartResult {
  readonly connected: ReadonlyArray<PlatformName>;
  readonly failed: ReadonlyArray<{ readonly platform: PlatformName; readonly reason: string }>;
}

const DEFAULT_DRAIN_MS = 10_000;

/** Typing indicators last 5-10 s on the platforms that expire them; renew inside that. */
const TYPING_RENEW_MS = 4_000;

/**
 * Show a typing indicator on `channelId` until the returned function is awaited. The indicator is
 * cosmetic: a failing adapter never fails the turn, and the renewal timer never keeps the process alive.
 */
function keepTyping(adapter: BasePlatformAdapter, channelId: string): () => Promise<void> {
  const swallow = (p: Promise<void>): Promise<void> => p.catch(() => undefined);
  const start = (): Promise<void> =>
    swallow(Promise.resolve().then(() => adapter.startTyping(channelId)));
  void start();
  const timer = setInterval(() => void start(), TYPING_RENEW_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await swallow(Promise.resolve().then(() => adapter.stopTyping(channelId)));
  };
}
const DEFAULT_COMMAND_PREFIXES: ReadonlyArray<string> = ["/"];

/**
 * The target of a stream for an event whose platform no adapter here serves: it cannot edit, so
 * the stream sends once at the end, and that send answers `no_adapter`, as `ctx.reply` does.
 */
class UnroutableAdapter extends BasePlatformAdapter {
  readonly platform: PlatformName;

  constructor(event: GatewayMessageEvent) {
    super();
    this.platform = event.platform;
  }

  override async connect(): Promise<boolean> {
    return false;
  }

  override async disconnect(): Promise<void> {
    /* nothing was connected */
  }

  override async sendMessage(_out: OutboundMessage): Promise<SendResult> {
    return {
      ok: false,
      error: { code: "no_adapter", message: `no adapter for ${this.platform}` },
    };
  }

  override onInbound(_handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    return () => undefined;
  }

  override async deliver(_event: GatewayMessageEvent): Promise<"no_handler"> {
    return "no_handler";
  }
}

interface ConnectOutcome {
  readonly connected: BasePlatformAdapter[];
  readonly failed: StartResult["failed"][number][];
  /** Adapters whose connect threw a transient error, for the reconnect policy. */
  readonly retryable: BasePlatformAdapter[];
}

type Redact = (text: string) => string;

interface IsolatedResult {
  readonly adapter: BasePlatformAdapter;
  readonly failure: StartResult["failed"][number] | undefined;
  readonly retry: boolean;
}

function connectFailureReason(outcome: PromiseSettledResult<boolean>, redact: Redact): string {
  if (outcome.status === "fulfilled") return "connect returned false";
  const message = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
  // A connect error can echo the credential it was given.
  return redact(message);
}

/** A credential refusal will fail identically on every retry, so it is never retried. */
function isTerminalConnectError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as Record<string, unknown>;
  for (const key of ["status", "statusCode", "httpStatus"]) {
    if (e[key] === 401 || e[key] === 403) return true;
  }
  if (e.errcode === "M_UNKNOWN_TOKEN" || e.errcode === "M_FORBIDDEN") return true;
  const message = typeof e.message === "string" ? e.message : "";
  return /\b(?:http|status(?: code)?)\s*:?\s*(?:401|403)\b|unauthori[sz]ed|forbidden/i.test(
    message,
  );
}

/**
 * Disconnect every adapter the runner is giving back, from a rollback, an overtaken start or
 * `stop()`. A disconnect that fails does not stop the others and does not change how the caller
 * settles, but it is reported: such an adapter may still hold its platform session, and a
 * discarded failure left that state with no trace.
 */
async function releaseAdapters(
  adapters: ReadonlyArray<BasePlatformAdapter>,
  during: string,
  redact: Redact = redactSecrets,
): Promise<void> {
  await Promise.all(
    adapters.map(async (a) => {
      try {
        await a.disconnect();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        reportDiagnostic(
          "gateway",
          `adapter "${a.platform}" disconnect failed while ${during}: ${redact(message)}`,
        );
      }
    }),
  );
}

/**
 * Holds the registered adapters and dispatches inbound events through
 * the hook chain to the user handler. Use the sugar `runner.command(...)`
 * for slash command dispatch with word-boundary matching (EC-A).
 *
 * @public
 */
export class GatewayRunner {
  private readonly hookExecutor: HookExecutor;
  private readonly inflight = new Set<Promise<void>>();
  private readonly unsubs: Array<() => void> = [];
  /** Slash command registry: name → handler (word-boundary match, EC-A). */
  private readonly commands = new Map<string, GatewayHandler>();
  private startResult: StartResult | undefined;
  /** The start that has not settled yet, shared by every overlapping `start()` call. */
  private startInFlight: Promise<StartResult> | undefined;
  private stopped = false;
  private readonly retryTimers = new Set<NodeJS.Timeout>();
  private readonly connectedAdapters = new Set<BasePlatformAdapter>();
  private readonly redact: Redact;

  constructor(private readonly opts: GatewayRunnerOptions) {
    this.hookExecutor = new HookExecutor(opts.hooks ?? []);
    const secrets = opts.secrets ?? [];
    this.redact = (text) => redactSecrets(maskSecrets(text, secrets));
  }

  /** The registered adapter for a platform, connected or not. */
  adapter(platform: PlatformName): BasePlatformAdapter | undefined {
    return this.opts.adapters.find((a) => a.platform === platform);
  }

  /** The adapters started now (a snapshot); updated by connects, retries and `stop()`. */
  connected(): BasePlatformAdapter[] {
    return [...this.connectedAdapters];
  }

  private emitState(platform: PlatformName, state: AdapterState, reason?: string): void {
    if ((this.opts.connectFailure ?? "rollback") !== "isolate") return;
    try {
      this.opts.onAdapterState?.(platform, state, reason);
    } catch {
      /* a throwing observer must not break the runner */
    }
  }

  /**
   * Register a slash command. Match rule (EC-A): text === "/" + name
   * OR text.startsWith("/" + name + " ") OR text.startsWith("/" + name + "@").
   *
   * @public
   */
  command(name: string, handler: GatewayHandler): void {
    this.commands.set(name, handler);
  }

  /**
   * Connect the adapters and wire inbound dispatch for the ones that connected.
   *
   * Resolves with what connected. A second call after the first resolved returns the same result
   * without connecting again.
   *
   * Overlapping calls share one start; a start overtaken by stop resolves with no adapter connected.
   * A call made before `stop()` while another is still connecting connects nothing and settles
   * with it; a call made after `stop()` throws `runner_stopped`. When `stop()` runs before the
   * connect settles, the adapters that connected are disconnected, no inbound dispatch is wired,
   * and the start resolves `{ connected: [], failed }`, keeping the `"isolate"` failures. Under
   * `"rollback"`, a connect that fails still rejects the start.
   *
   * Under `connectFailure: "rollback"`, every connect settles before the rollback, so a failing
   * start rejects only once its slowest connect settles, as a successful one resolves only then.
   *
   * An adapter whose `disconnect()` fails while a start rolls back, or while a start that `stop()`
   * overtook gives its adapters back, is named on stderr with the error redacted; how the start
   * settles does not change.
   *
   * @throws {GatewayLifecycleError} `runner_stopped` — the runner was already
   * stopped. A stopped runner is spent; construct a new one.
   * @throws {Error} under the default `connectFailure: "rollback"`, the first connect failure, after
   * every connect settled and the adapters that did connect were disconnected.
   */
  async start(): Promise<StartResult> {
    if (this.stopped) {
      // Silently reconnecting here is what produced the unstoppable runner:
      // `stop()` cleared `connected` but never `stopped`, so a second start()
      // passed the guard below and rewired everything, while the next stop()
      // returned at its own guard without disconnecting anything (#39).
      throw new GatewayLifecycleError({
        code: "runner_stopped",
        message:
          "GatewayRunner.start(): this runner has already been stopped and cannot be restarted. Construct a new GatewayRunner instead.",
      });
    }
    if (this.startResult !== undefined) return this.startResult;
    if (this.startInFlight === undefined) {
      // Recorded in the same synchronous section that calls `connect()`, before anything awaits: a
      // guard on `startResult` alone, written after the connect, let an overlapping call connect
      // every adapter a second time.
      const pending = this.runStart();
      this.startInFlight = pending;
      // A rejected start is not memoised, so a later call connects again. The identity check is
      // defensive: this handler is the first reaction on `pending`, so no newer record can exist
      // yet. The returned promise still carries the rejection to every caller.
      pending.catch(() => {
        if (this.startInFlight === pending) this.startInFlight = undefined;
      });
    }
    return this.startInFlight;
  }

  private async runStart(): Promise<StartResult> {
    const result =
      (this.opts.connectFailure ?? "rollback") === "isolate"
        ? await this.connectIsolated()
        : await this.connectAllOrRollback();
    if (this.stopped) {
      // stop() ran while the connect was pending: it disconnected these adapters before their
      // connect settled, and a later stop() returns at its guard. Wiring them would leave a live
      // adapter on a stopped runner.
      await releaseAdapters(
        result.connected,
        "releasing a start that stop() overtook",
        this.redact,
      );
      this.connectedAdapters.clear();
      this.startResult = { connected: [], failed: result.failed };
      return this.startResult;
    }
    this.wireInbound(result.connected);
    for (const a of result.connected) this.connectedAdapters.add(a);
    this.startResult = {
      connected: result.connected.map((a) => a.platform),
      failed: result.failed,
    };
    for (const adapter of result.retryable) {
      const policy = this.opts.reconnect;
      if (policy === undefined) break;
      this.scheduleReconnect(adapter, 1, new ReconnectBackoff(policy));
    }
    return this.startResult;
  }

  /** Retry one adapter after its backoff delay; reschedules itself until it connects or gives up. */
  private scheduleReconnect(
    adapter: BasePlatformAdapter,
    attempt: number,
    backoff: ReconnectBackoff,
  ): void {
    const policy = this.opts.reconnect;
    if (policy === undefined || this.stopped) return;
    const delay = backoff.nextDelayMs();
    if (delay === undefined) {
      reportDiagnostic(
        "gateway",
        `adapter "${adapter.platform}" gave up reconnecting after ${policy.maxAttempts} attempts`,
      );
      return;
    }
    const timer = setTimeout(() => {
      this.retryTimers.delete(timer);
      void this.reconnectOnce(adapter, attempt, backoff);
    }, delay);
    // A pending retry must not keep the process alive on its own; `stop()` clears it anyway.
    timer.unref();
    this.retryTimers.add(timer);
    reportDiagnostic(
      "gateway",
      `adapter "${adapter.platform}" reconnect attempt ${attempt} in ${delay}ms`,
    );
    this.emitState(adapter.platform, "retrying", `reconnect attempt ${attempt} in ${delay}ms`);
  }

  private async reconnectOnce(
    adapter: BasePlatformAdapter,
    attempt: number,
    backoff: ReconnectBackoff,
  ): Promise<void> {
    if (this.stopped) return;
    try {
      if (await adapter.connect()) {
        if (this.stopped) {
          await releaseAdapters(
            [adapter],
            "releasing a reconnect that stop() overtook",
            this.redact,
          );
          return;
        }
        this.wireInbound([adapter]);
        this.connectedAdapters.add(adapter);
        this.emitState(adapter.platform, "connected");
        const prev = this.startResult ?? { connected: [], failed: [] };
        this.startResult = {
          connected: [...prev.connected, adapter.platform],
          failed: prev.failed.filter((f) => f.platform !== adapter.platform),
        };
        reportDiagnostic(
          "gateway",
          `adapter "${adapter.platform}" connected on attempt ${attempt}`,
        );
        return;
      }
      if (this.opts.reconnect?.retryFalse) {
        reportDiagnostic(
          "gateway",
          `adapter "${adapter.platform}" reconnect attempt ${attempt} answered false`,
        );
      } else {
        reportDiagnostic(
          "gateway",
          `adapter "${adapter.platform}" refused to connect; not retrying`,
        );
        return;
      }
    } catch (err) {
      const reason = connectFailureReason({ status: "rejected", reason: err }, this.redact);
      if (isTerminalConnectError(err)) {
        this.emitState(adapter.platform, "failed", reason);
        reportDiagnostic(
          "gateway",
          `adapter "${adapter.platform}" credentials rejected: ${reason}; not retrying`,
        );
        return;
      }
      reportDiagnostic(
        "gateway",
        `adapter "${adapter.platform}" reconnect attempt ${attempt} failed: ${reason}`,
      );
    }
    this.scheduleReconnect(adapter, attempt + 1, backoff);
  }

  /**
   * All or nothing: when any connect fails, disconnect the adapters that did connect, then rethrow
   * the first failure. Every connect settles before the rollback: rolling back while one is still
   * pending left that adapter live once it connected.
   */
  private async connectAllOrRollback(): Promise<ConnectOutcome> {
    const adapters = this.opts.adapters;
    // In the order they occur. Its length decides, never a value's truthiness, so a connect that
    // rejects with `undefined` still rolls back.
    const failures: unknown[] = [];
    const settled = await Promise.allSettled(
      adapters.map(async (a) => {
        let ok: boolean;
        try {
          // Inside the `try`, a `connect()` that throws before returning a promise lands here too.
          ok = await a.connect();
        } catch (err) {
          failures.push(err);
          throw err;
        }
        if (!ok) {
          const refusal = new Error(`adapter "${a.platform}" connect returned false`);
          failures.push(refusal);
          throw refusal;
        }
      }),
    );
    if (failures.length > 0) {
      // "fulfilled" means connected: a refusal and a throw both reject their wrapper.
      const connected = adapters.filter((_, i) => settled[i]?.status === "fulfilled");
      await releaseAdapters(connected, "rolling back a failed start", this.redact);
      throw failures[0];
    }
    return { connected: [...adapters], failed: [], retryable: [] };
  }

  /**
   * Connect every adapter and keep the ones that connected. The `async` wrapper turns a
   * synchronous throw inside `connect()` into a rejection `allSettled` sees; a bare
   * `a => a.connect()` would let it escape `map` and reject `start()` itself.
   */
  private async connectIsolated(): Promise<ConnectOutcome> {
    const adapters = this.opts.adapters;
    const results = await Promise.all(adapters.map((a) => this.connectOne(a)));
    const connected: BasePlatformAdapter[] = [];
    const failed: StartResult["failed"][number][] = [];
    const retryable: BasePlatformAdapter[] = [];
    for (const r of results) {
      if (r.failure === undefined) connected.push(r.adapter);
      else failed.push(r.failure);
      if (r.retry) retryable.push(r.adapter);
    }
    return { connected, failed, retryable };
  }

  /** Connect one adapter, bounded by `connectTimeoutMs`, and report its state as it settles. */
  private async connectOne(adapter: BasePlatformAdapter): Promise<IsolatedResult> {
    const attempt = Promise.allSettled([(async () => adapter.connect())()]).then(
      ([r]) => r as PromiseSettledResult<boolean>,
    );
    const ms = this.opts.connectTimeoutMs;
    if (ms === undefined) return this.classify(adapter, await attempt);
    let timer: NodeJS.Timeout | undefined;
    const first = await Promise.race([
      attempt,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), ms);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (first !== "timeout") return this.classify(adapter, first);
    void attempt.then((late) => this.releaseLateConnect(adapter, late));
    const reason = `connect timed out after ${ms}ms`;
    this.emitState(adapter.platform, "timed_out", reason);
    return { adapter, failure: { platform: adapter.platform, reason }, retry: true };
  }

  /** A connect that finished after the runner gave up on it must not stay connected unseen. */
  private releaseLateConnect(
    adapter: BasePlatformAdapter,
    late: PromiseSettledResult<boolean>,
  ): void {
    if (late.status === "rejected") {
      this.emitState(adapter.platform, "failed", connectFailureReason(late, this.redact));
      return;
    }
    if (!late.value) return;
    if (this.connectedAdapters.has(adapter)) return; // a retry connected it meanwhile
    void releaseAdapters([adapter], "releasing a connect that timed out", this.redact);
  }

  private classify(
    adapter: BasePlatformAdapter,
    outcome: PromiseSettledResult<boolean>,
  ): IsolatedResult {
    if (outcome.status === "fulfilled" && outcome.value) {
      this.connectedAdapters.add(adapter);
      this.emitState(adapter.platform, "connected");
      return { adapter, failure: undefined, retry: false };
    }
    const reason = connectFailureReason(outcome, this.redact);
    this.emitState(adapter.platform, "failed", reason);
    const retry =
      outcome.status === "rejected"
        ? !isTerminalConnectError(outcome.reason)
        : outcome.value === false && this.opts.reconnect?.retryFalse === true;
    return { adapter, failure: { platform: adapter.platform, reason }, retry };
  }

  private wireInbound(adapters: ReadonlyArray<BasePlatformAdapter>): void {
    for (const a of adapters) {
      // Fire-and-forget: grammy / discord.js await this callback. If we
      // awaited dispatch synchronously, the platform's event loop would
      // serialize all inbound messages behind whichever handler is
      // currently running (dogfood-2026-05-21 bug). Wrap the dispatch
      // promise in `inflight` synchronously so `stop()` still drains it.
      const unsub = a.onInbound(async (event) => {
        const p = this.dispatch(event, a);
        this.inflight.add(p);
        p.finally(() => this.inflight.delete(p));
        // Resolve immediately so the platform's event loop continues to
        // the next update. The real handler completes via the dispatch
        // promise tracked in `inflight` (preserves EC-E drain semantics).
      });
      this.unsubs.push(unsub);
    }
  }

  /**
   * Stop the runner. Drains in-flight handlers up to `drainTimeoutMs`,
   * then disconnects adapters. Idempotent (EC-E). A disconnect that fails does not make `stop()`
   * reject and does not stop the other disconnects; it is written to stderr, redacted, naming the
   * platform.
   *
   * An adapter still connecting under an in-flight start is released when that start settles;
   * `stop()` does not wait for it.
   */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;

    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch {
        /* ignore */
      }
    }
    this.unsubs.length = 0;
    for (const t of this.retryTimers) clearTimeout(t);
    this.retryTimers.clear();
    this.connectedAdapters.clear();

    const drainMs = this.opts.drainTimeoutMs ?? DEFAULT_DRAIN_MS;
    if (this.inflight.size > 0) {
      // The loser of the race has to be cancelled explicitly. `Promise.race`
      // settles on the first branch and abandons the other, but an abandoned
      // `setTimeout` is still a scheduled timer, and a scheduled timer keeps
      // Node's event loop alive: `stop()` returned in 0ms while the process
      // only exited `drainMs` later, so a bot stopping on SIGINT hung for the
      // whole drain window before dying (#37).
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.all([...this.inflight]).then(() => undefined),
          new Promise<void>((r) => {
            timer = setTimeout(r, drainMs);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    await releaseAdapters([...new Set(this.opts.adapters)], "stopping the runner", this.redact);
  }

  /**
   * @internal Test seam, following `EmailAdapter._threadStoreSize`. The drain set must SHRINK: a
   * settled dispatch that is never removed is a leak that grows for the life of the process, and it
   * is invisible from the outside — `stop()` drains correctly either way, because settled promises
   * resolve immediately whether or not anyone deleted them.
   */
  get _inflightSize(): number {
    return this.inflight.size;
  }

  /**
   * EC-D: answer a blocking hook's `message`, with its `buttons`, before the short-circuit. A send
   * that throws reaches `on_error` and a redacted log line (EC-F); a refused one (`ok: false`)
   * already reached `post_outbound` and is also written to stderr, for an app with no such hook,
   * which would otherwise never learn that its buttons were refused.
   */
  private async autoReply(
    event: GatewayMessageEvent,
    ctx: GatewayContext,
    decision: HookDecision,
  ): Promise<void> {
    if (decision.message === undefined || decision.message.length === 0) return;
    const options = decision.buttons === undefined ? undefined : { buttons: decision.buttons };
    const sent = await ctx.reply(decision.message, options).catch(async (err) => {
      const error = err as Error;
      await this.hookExecutor.fireOnError({ event, error });
      reportDiagnostic("gateway", `auto-reply error: ${this.redact(error.message)}`);
      return undefined;
    });
    if (sent?.ok === false && sent.error !== undefined) {
      reportDiagnostic(
        "gateway",
        `auto-reply refused: ${sent.error.code}: ${this.redact(sent.error.message)}`,
      );
    }
  }

  /** @internal */
  private async dispatch(event: GatewayMessageEvent, adapter: BasePlatformAdapter): Promise<void> {
    const streams: StreamingReply[] = [];
    const checklists: ProgressChecklist[] = [];
    const ctx = this.buildContext(event, adapter, streams, checklists);

    // 1. pre_inbound hooks (EC-D auto-reply on block+message).
    const decision = await this.hookExecutor.firePreInbound({ event });
    if (decision.block === true) {
      await this.autoReply(event, ctx, decision);
      return;
    }

    // 2. Slash command dispatch with word-boundary match (EC-A).
    const slashHandler = this.matchSlashCommand(event);
    const handler = slashHandler ?? this.opts.handler;

    // 3. Run handler with try/catch → on_error + redacted log (EC-F).
    // Note: dispatch DOES await the work internally so the dispatch promise
    // tracks completion (EC-E drain). The fire-and-forget happens at the
    // CALLER level (start()'s onInbound wrapper) so grammy/discord.js are
    // not serialized — see D192 (2026-05-21 dogfood discovery).
    const work = (async () => {
      const stopTyping = keepTyping(adapter, event.channel.id);
      let failed = false;
      try {
        await handler(event, ctx);
      } catch (err) {
        failed = true;
        await this.hookExecutor.fireOnError({ event, error: err as Error });
        reportDiagnostic("gateway", `handler error: ${this.redact((err as Error).message)}`);
      } finally {
        await this.finishOpenChecklists(event, checklists, failed);
        await this.finishOpenStreams(event, streams);
        await stopTyping();
      }
    })();
    this.inflight.add(work);
    work.finally(() => this.inflight.delete(work));
    await work;
  }

  /**
   * EC-A: word-boundary slash command match. Prevents `/skill` from
   * shadowing `/skills`. Returns the handler if a command matches,
   * undefined otherwise.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: prefix-scan + word-boundary loop is one cohesive matcher; splitting hurts readability.
  private matchSlashCommand(event: GatewayMessageEvent): GatewayHandler | undefined {
    const text = event.text;
    const prefixes = this.opts.commandPrefixes ?? DEFAULT_COMMAND_PREFIXES;
    let activePrefix: string | undefined;
    for (const p of prefixes) {
      if (text.startsWith(p)) {
        activePrefix = p;
        break;
      }
    }
    if (activePrefix === undefined) return undefined;

    for (const [name, handler] of this.commands) {
      const full = `${activePrefix}${name}`;
      if (text === full) return handler;
      if (text.startsWith(`${full} `)) return handler;
      if (text.startsWith(`${full}@`)) return handler;
    }
    return undefined;
  }

  /** EC-G: per-event ctx whose reply routes to the matching adapter. */
  private buildContext(
    event: GatewayMessageEvent,
    adapter: BasePlatformAdapter,
    streams: StreamingReply[],
    checklists: ProgressChecklist[] = [],
  ): GatewayContext {
    return {
      event,
      reply: async (text, opts) =>
        this.deliver(event, adapter, {
          channel: event.channel,
          text,
          ...(opts?.format !== undefined ? { format: opts.format } : {}),
          ...attachmentsOf(opts?.attachments),
          ...buttonsOf(opts?.buttons),
          ...cardOf(opts?.card),
        }),
      stream: (opts) => {
        // As for `reply`, the receiving adapter answers only for its own platform's events.
        const target = adapter.platform === event.platform ? adapter : new UnroutableAdapter(event);
        const reply = new StreamingReply(target, {
          channel: event.channel,
          ...(opts?.format !== undefined ? { format: opts.format } : {}),
          ...(opts?.minInitialChars !== undefined ? { minInitialChars: opts.minInitialChars } : {}),
          onFinished: (outbound, result) =>
            this.hookExecutor.firePostOutbound({ event, outbound, result }),
        });
        streams.push(reply);
        return reply;
      },
      checklist: (opts) => {
        const target = adapter.platform === event.platform ? adapter : new UnroutableAdapter(event);
        const list = new ProgressChecklist(target, {
          ...opts,
          channel: event.channel,
          replyTo: inboundMessageId(event),
        });
        checklists.push(list);
        return list;
      },
    };
  }

  /**
   * Finish the lists a handler left open, so no edit timer outlives the turn: `done` when the
   * handler returned, `failed` when it threw.
   */
  private async finishOpenChecklists(
    event: GatewayMessageEvent,
    checklists: ReadonlyArray<ProgressChecklist>,
    failed: boolean,
  ): Promise<void> {
    for (const list of checklists) {
      if (list.isFinished) continue;
      try {
        await list.finish(failed ? "failed" : "done");
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        await this.hookExecutor.fireOnError({ event, error });
        reportDiagnostic("gateway", `checklist finish error: ${this.redact(error.message)}`);
      }
    }
  }

  /**
   * Finish the streams a handler left open, so the last text is delivered and no preview timer
   * outlives the turn. A stream with no text is left alone: there is nothing to deliver.
   */
  private async finishOpenStreams(
    event: GatewayMessageEvent,
    streams: ReadonlyArray<StreamingReply>,
  ): Promise<void> {
    for (const stream of streams) {
      if (stream.isFinished || stream.text.length === 0) continue;
      try {
        await stream.finish();
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        await this.hookExecutor.fireOnError({ event, error });
        reportDiagnostic("gateway", `stream finish error: ${this.redact(error.message)}`);
      }
    }
  }

  /**
   * Send one outbound on behalf of `event` and report it to `post_outbound`.
   *
   * Every reply leaves through here so the hook fires exactly once per attempt —
   * including the EC-D auto-reply, and including the attempt that finds no
   * adapter for the platform. An audit hook that counted only the deliveries
   * which reached a transport would omit precisely the ones that went nowhere.
   *
   * An outbound with attachments for an adapter that does not declare `supportsAttachments` is
   * refused here as `attachments_unsupported`, with no `sendMessage` call, so an adapter that
   * ignores the field cannot drop the image and report success (B-674). Buttons the adapter's
   * `capabilities.buttons` does not cover are refused the same way, as `buttons_unsupported` or
   * `invalid_buttons` (issue #4).
   *
   * `post_outbound` observes; it does not intercept. The adapter's `SendResult`
   * is returned to the caller unchanged, and `HookExecutor` already contains a
   * throwing hook, so a broken observer cannot turn a delivered reply into a
   * failed one.
   *
   * @internal
   */
  private async deliver(
    event: GatewayMessageEvent,
    adapter: BasePlatformAdapter | undefined,
    outbound: OutboundMessage,
  ): Promise<SendResult> {
    // The receiving adapter answers, but only for its own platform's events.
    const target = adapter?.platform === event.platform ? adapter : undefined;
    const result: SendResult =
      target === undefined
        ? { ok: false, error: { code: "no_adapter", message: `no adapter for ${event.platform}` } }
        : (refuseUnsupportedAttachments(target, outbound) ??
          refuseUnsupportedButtons(target, outbound) ??
          refuseUnsupportedCard(target, outbound) ??
          (await target.sendMessage(outbound)));
    await this.hookExecutor.firePostOutbound({ event, outbound, result });
    return result;
  }
}
