/**
 * `RaftAdapter` — `BasePlatformAdapter` over `raft agent bridge`, the Raft CLI's wake-hint client.
 *
 * `connect()` opens a wake endpoint on an ephemeral 127.0.0.1 port and starts
 * `raft [--profile <p>] agent bridge [--expected-agent <id>] --wake-adapter wake-channel
 * --wake-channel-endpoint <endpoint>` with a fresh per-process token in `RAFT_CHANNEL_TOKEN`. Each
 * authenticated, content-free wake hint the bridge delivers becomes one event, once per wake id in
 * 24 hours. A wake carries no message: the event's text tells the agent how to read what is
 * pending with the CLI. A reply runs `raft [--profile <p>] message send --target <target> --json`
 * with the text on stdin. The CLI holds its own Raft login, so the adapter carries no secret.
 *
 * @public
 */

import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";

import {
  BasePlatformAdapter,
  channelConfigReaders,
  type MessageEvent as GatewayMessageEvent,
  type OutboundMessage,
  type SendResult,
} from "loopzero-gateway";

import { refuseAttachments } from "./refuse-attachments.js";
import { runMessageSend } from "./send.js";
import type { RaftAdapterOptions, RaftChild, RaftSpawn } from "./types.js";
import { isRaftSendTarget, type WakeHint, WakeReplayGuard, wakeEvent } from "./wake.js";
import { startWakeServer, type WakeOutcome, type WakeServer } from "./wake-server.js";

const LABEL = "gateway-raft";
const DEFAULT_REPLY_TIMEOUT_MS = 30_000;
/** A Raft CLI profile slug; anything else could not have been created by `--profile-slug`. */
const PROFILE_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const { invalid } = channelConfigReaders("gateway-raft");

const defaultSpawn: RaftSpawn = (command, args, options) =>
  nodeSpawn(command, [...args], { env: options.env, stdio: ["pipe", "pipe", "pipe"] });

function log(line: string): void {
  process.stderr.write(`[${LABEL}] ${line}\n`);
}

/**
 * Raft External Agent adapter.
 *
 * `connect()` answers `true` once the wake endpoint listens and the bridge process has started,
 * and `false` when either fails. If the bridge exits later the adapter is disconnected and
 * `sendMessage` answers `not_connected`; call `connect()` again to resume.
 *
 * @public
 */
export class RaftAdapter extends BasePlatformAdapter {
  readonly platform = "raft" as const;
  private readonly command: string;
  private readonly profile: string | undefined;
  private readonly spawnFn: RaftSpawn;
  private readonly opts: RaftAdapterOptions;
  private readonly now: () => number;
  private readonly replay: WakeReplayGuard;
  private readonly runtimeSession = randomUUID();
  private handler: ((event: GatewayMessageEvent) => Promise<void>) | undefined;
  private bridge: RaftChild | undefined;
  private server: WakeServer | undefined;
  private connected = false;
  /** Wakes run one after another, in the order the bridge delivered them. */
  private queue: Promise<void> = Promise.resolve();

  constructor(opts: RaftAdapterOptions = {}) {
    super();
    if (opts.profile !== undefined && !PROFILE_SLUG.test(opts.profile)) {
      throw invalid("profile", "a Raft profile slug (letters, digits, '.', '_' or '-')");
    }
    if (opts.expectedAgentId !== undefined && !/^\S+$/.test(opts.expectedAgentId)) {
      throw invalid("expectedAgentId", "a Raft agent id with no whitespace");
    }
    this.opts = opts;
    this.command = opts.command ?? "raft";
    this.profile = opts.profile;
    this.spawnFn = opts.spawn ?? defaultSpawn;
    this.now = opts.now ?? Date.now;
    this.replay = new WakeReplayGuard(this.now);
  }

  /** `--profile <p>` when a profile is configured; otherwise the CLI reads `RAFT_PROFILE`. */
  private profileArgs(): string[] {
    return this.profile === undefined ? [] : ["--profile", this.profile];
  }

  async connect(): Promise<boolean> {
    if (this.connected) return true;
    const token = randomBytes(32).toString("hex");
    let server: WakeServer;
    try {
      server = await startWakeServer({
        token,
        runtimeSession: this.runtimeSession,
        sink: (hint) => this.accept(hint),
        log,
      });
    } catch (err) {
      log(`wake endpoint failed to listen: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    const args = [
      ...this.profileArgs(),
      "agent",
      "bridge",
      ...(this.opts.expectedAgentId === undefined
        ? []
        : ["--expected-agent", this.opts.expectedAgentId]),
      "--wake-adapter",
      "wake-channel",
      "--wake-channel-endpoint",
      server.endpoint,
    ];
    const child = await this.startBridge(args, token);
    if (child === undefined) {
      server.close();
      return false;
    }
    this.server = server;
    this.bridge = child;
    this.connected = true;
    child.on("close", (code) => {
      if (this.bridge !== child) return;
      log(`agent bridge exited with ${String(code)}; call connect() again to resume`);
      this.drop();
    });
    return true;
  }

  /** The started bridge, or `undefined` when the CLI could not be run. */
  private startBridge(args: readonly string[], token: string): Promise<RaftChild | undefined> {
    let child: RaftChild;
    try {
      child = this.spawnFn(this.command, args, {
        env: { ...process.env, RAFT_CHANNEL_TOKEN: token },
      });
    } catch (err) {
      log(`${this.command} failed to start: ${err instanceof Error ? err.message : String(err)}`);
      return Promise.resolve(undefined);
    }
    // The bridge's own diagnostics go to stderr; its stdout is drained so it never blocks.
    child.stdout.resume();
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const line = chunk.trim();
      if (line !== "") log(`agent bridge: ${line.slice(0, 500)}`);
    });
    return new Promise((resolve) => {
      child.on("spawn", () => resolve(child));
      child.on("error", (err) => {
        log(`${this.command} failed: ${err.message}`);
        if (this.bridge === child) this.drop();
        resolve(undefined);
      });
    });
  }

  async disconnect(): Promise<void> {
    const child = this.bridge;
    this.drop();
    child?.kill("SIGTERM");
    await this.queue;
  }

  private drop(): void {
    this.bridge = undefined;
    this.connected = false;
    this.server?.close();
    this.server = undefined;
  }

  onInbound(handler: (event: GatewayMessageEvent) => Promise<void>): () => void {
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }

  /** Deliver an event that arrived out of band, through `runHandler`. */
  override async deliver(
    event: GatewayMessageEvent,
  ): Promise<"ok" | "no_handler" | "handler_threw"> {
    return this.runHandler(this.handler, event);
  }

  /**
   * Decide one authenticated hint. A replay inside 24 hours is acknowledged and not handled; with
   * no handler, or while stopping, the hint is refused and not remembered, so the bridge's retry
   * is handled. An accepted hint is queued and answered at once: the bridge does not wait for the
   * agent's turn.
   */
  private accept(hint: WakeHint): WakeOutcome {
    if (!this.connected) return "stopping";
    const handler = this.handler;
    if (handler === undefined) return "no_handler";
    if (!this.replay.claim(hint.eventId)) return "duplicate";
    const event = wakeEvent(hint, {
      command: this.command,
      ...(this.profile === undefined ? {} : { profile: this.profile }),
      receivedAt: this.now(),
    });
    this.queue = this.queue.then(async () => {
      const outcome = await this.runHandler(this.handler, event);
      if (outcome === "handler_threw") log(`handler threw on wake ${hint.eventId}`);
    });
    return "accepted";
  }

  async sendMessage(out: OutboundMessage): Promise<SendResult> {
    return refuseAttachments(out) ?? this.sendText(out);
  }

  private async sendText(out: OutboundMessage): Promise<SendResult> {
    const refused = this.refuseUnsendable(out, {
      className: "RaftAdapter",
      connected: this.connected,
      channel: {
        valid: isRaftSendTarget,
        message:
          "channel.id must be a Raft send target: #channel, #channel:<thread>, dm:@peer or dm:@peer:<thread>",
      },
    });
    if (refused !== undefined) return refused;
    return runMessageSend({
      spawn: this.spawnFn,
      command: this.command,
      args: [...this.profileArgs(), "message", "send", "--target", out.channel.id, "--json"],
      text: this.outboundText(out),
      timeoutMs: this.opts.replyTimeoutMs ?? DEFAULT_REPLY_TIMEOUT_MS,
    });
  }
}
