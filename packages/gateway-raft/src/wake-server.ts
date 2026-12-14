/**
 * The loopback HTTP endpoint `raft agent bridge --wake-adapter wake-channel` delivers wake hints to.
 *
 * Raft documents the bridge flags and that the endpoint is the runtime's localhost `/wake`
 * (https://docs.raft.build, "Wake-ups, inbox acknowledgement, and status", read 2026-12-01). It does
 * not document the request the bridge sends; what is implemented here is the contract OpenClaw's
 * Raft channel serves (openclaw/openclaw `extensions/raft/src/gateway.ts` at commit
 * 3f488adafb57edf559dd3f814d3bc8911788d067, read 2026-12-01):
 *
 * - `POST /wake` with the per-process token in `x-raft-bridge-token` and a JSON body of at most
 *   16 KiB; answered `202 { ok, accepted, runtimeSession }`, plus `duplicate: true` for a replay.
 * - `GET /activity/drain` with the same token; answered with an empty `raft-activity-drain.v1`
 *   batch, since this adapter has no runtime activity to report.
 * - `GET /health`; answered `{ ok: true }` without a token.
 *
 * The server binds 127.0.0.1 only: the token travels in plain HTTP and nothing off the host may
 * reach it.
 */

import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { parseWakeHint, type WakeHint } from "./wake.js";

/** The only address the wake endpoint listens on. */
export const WAKE_HOST = "127.0.0.1";
/** The header the bridge carries the per-process token in. */
export const WAKE_TOKEN_HEADER = "x-raft-bridge-token";
/** The largest wake body read; a larger one is answered 413. */
export const MAX_WAKE_BODY_BYTES = 16 * 1024;
/** The schema of the activity batch the bridge drains after each wake pass. */
export const ACTIVITY_DRAIN_SCHEMA = "raft-activity-drain.v1";

/** What the adapter did with an accepted hint. */
export type WakeOutcome = "accepted" | "duplicate" | "no_handler" | "stopping";

/** What the server calls for each authenticated, well-formed hint. */
export type WakeSink = (hint: WakeHint) => WakeOutcome | Promise<WakeOutcome>;

/** A request the endpoint refuses, with the status it answers. */
class WakeRequestError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(text),
  });
  response.end(text);
}

function tokenMatches(request: IncomingMessage, expected: Buffer): boolean {
  const value = request.headers[WAKE_TOKEN_HEADER];
  if (typeof value !== "string") return false;
  const given = Buffer.from(value, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The body as JSON. Past the limit the rest is read and discarded rather than the stream being
 * destroyed, so the 413 still reaches the bridge.
 */
function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;
    request.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_WAKE_BODY_BYTES) tooLarge = true;
      if (!tooLarge) chunks.push(chunk);
    });
    request.on("error", (cause: Error) =>
      reject(new WakeRequestError(400, `Wake payload could not be read: ${cause.message}`)),
    );
    request.on("end", () => {
      if (tooLarge) {
        reject(new WakeRequestError(413, "Wake payload exceeds the 16 KiB limit."));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new WakeRequestError(400, "Wake payload must be valid JSON."));
      }
    });
  });
}

const REFUSED_OUTCOME: Readonly<Record<"no_handler" | "stopping", string>> = {
  no_handler: "No handler is subscribed to Raft wakes yet.",
  stopping: "The Raft adapter is stopping.",
};

/** Which of the three routes a request is for. */
function routeOf(request: IncomingMessage): "health" | "drain" | "wake" | "unknown" {
  const path = new URL(request.url ?? "/", `http://${WAKE_HOST}`).pathname;
  if (request.method === "GET" && path === "/health") return "health";
  if (request.method === "GET" && path === "/activity/drain") return "drain";
  if (request.method === "POST" && path === "/wake") return "wake";
  return "unknown";
}

/** The 202 body for an authenticated wake body, or the refusal it is answered with. */
async function wakeAnswer(
  options: { readonly runtimeSession: string; readonly sink: WakeSink },
  body: unknown,
): Promise<Record<string, unknown>> {
  const hint = parseWakeHint(body);
  if ("reason" in hint) throw new WakeRequestError(400, hint.message);
  const outcome = await options.sink(hint);
  if (outcome === "no_handler" || outcome === "stopping") {
    // 503, not 2xx: the bridge owns retries, and a wake nothing received must be retried.
    throw new WakeRequestError(503, REFUSED_OUTCOME[outcome]);
  }
  return {
    ok: true,
    accepted: true,
    runtimeSession: options.runtimeSession,
    ...(outcome === "duplicate" ? { duplicate: true } : {}),
  };
}

/** A running wake endpoint. */
export interface WakeServer {
  /** `http://127.0.0.1:<port>/wake`, the value of `--wake-channel-endpoint`. */
  readonly endpoint: string;
  /** Stop listening and drop every open connection. Idempotent. */
  close(): void;
}

/**
 * Start the endpoint on an ephemeral loopback port. `token` is the per-process secret the bridge
 * gets in `RAFT_CHANNEL_TOKEN`; `runtimeSession` is the stable id this process answers every wake
 * with; `sink` decides each hint; `log` receives one line per refused request.
 */
export async function startWakeServer(options: {
  readonly token: string;
  readonly runtimeSession: string;
  readonly sink: WakeSink;
  readonly log: (line: string) => void;
}): Promise<WakeServer> {
  const expected = Buffer.from(options.token, "utf8");
  const sockets = new Set<Socket>();

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const route = routeOf(request);
    if (route === "health") {
      sendJson(response, 200, { ok: true });
      return;
    }
    if (route === "unknown") {
      sendJson(response, 404, { error: "not found" });
      return;
    }
    if (!tokenMatches(request, expected)) {
      sendJson(response, 401, { error: "unauthorized" });
      return;
    }
    if (route === "drain") {
      sendJson(response, 200, { schema: ACTIVITY_DRAIN_SCHEMA, events: [], dropped: 0 });
      return;
    }
    sendJson(response, 202, await wakeAnswer(options, await readBody(request)));
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const status = error instanceof WakeRequestError ? error.statusCode : 500;
      const message = error instanceof WakeRequestError ? error.message : "Internal server error.";
      options.log(`wake request refused (${status}): ${message}`);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      sendJson(response, status, { error: message });
    });
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.listen(0, WAKE_HOST);
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Raft wake server did not bind a TCP port");
  }
  let closed = false;
  return {
    endpoint: `http://${WAKE_HOST}:${address.port}/wake`,
    close(): void {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
