/**
 * Vonage backend impl.
 *
 * - SDK: `@vonage/server-sdk` (peer-dep, optional).
 * - Signature: `Authorization: Bearer <JWT>` signed with the Signature
 *   Secret (NOT the API secret); see `vonage-jwt.ts`.
 *
 * @internal
 */

import type { SendResult } from "loopzero-gateway";
import type { SignatureContext, SMSBackend, SMSInbound } from "../backend-types.js";
import { BackendNotInstalledError } from "../errors.js";
import { normalizeInternationalE164 } from "../phone.js";
import type { VonageOptions } from "../types.js";
import { isSignedWebhook } from "./vonage-jwt.js";

interface VonageSmsClient {
  send(args: { to: string; from: string; text: string }): Promise<{
    messages?: Array<{ "message-id"?: string; messageId?: string; status?: string }>;
  }>;
}

interface VonageInstance {
  sms: VonageSmsClient;
}

interface VonageModule {
  Vonage: new (creds: {
    apiKey: string;
    apiSecret: string;
    signatureSecret?: string;
  }) => VonageInstance;
}

async function loadVonage(): Promise<VonageModule> {
  try {
    // SDK ships ESM/CJS variants; we narrow at call sites and pass through.
    const raw = await import("@vonage/server-sdk");
    return raw as unknown as VonageModule;
  } catch {
    throw new BackendNotInstalledError("vonage", "@vonage/server-sdk");
  }
}

export class VonageBackend implements SMSBackend {
  readonly kind = "vonage" as const;
  private vonage: VonageInstance | undefined;

  constructor(private readonly opts: VonageOptions) {}

  async connect(): Promise<boolean> {
    if (this.vonage !== undefined) return true;
    const { Vonage } = await loadVonage();
    this.vonage = new Vonage({
      apiKey: this.opts.apiKey,
      apiSecret: this.opts.apiSecret,
      signatureSecret: this.opts.signatureSecret,
    });
    return true;
  }

  async disconnect(): Promise<void> {
    this.vonage = undefined;
  }

  verifySignature(ctx: SignatureContext): boolean {
    const token = ctx.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    return token !== undefined && isSignedWebhook(token, this.opts.signatureSecret, ctx.rawBody);
  }

  parseInbound(ctx: SignatureContext): SMSInbound {
    let payload: Record<string, string> = {};
    try {
      payload = JSON.parse(ctx.rawBody) as Record<string, string>;
    } catch {
      payload = {};
    }
    return {
      from: normalizeInternationalE164(payload.msisdn ?? payload.from ?? ""),
      to: normalizeInternationalE164(payload.to ?? ""),
      body: payload.text ?? "",
      // The SMS API names the id `messageId`; the Messages API names it `message_uuid`.
      messageId: payload.messageId ?? payload["message-id"] ?? payload.message_uuid ?? "",
      receivedAt: Date.now(),
      raw: payload,
    };
  }

  async sendMessage(to: string, body: string): Promise<SendResult> {
    if (this.vonage === undefined) {
      return {
        ok: false,
        error: { code: "not_connected", message: "VonageBackend.connect() not called" },
      };
    }
    try {
      const resp = await this.vonage.sms.send({ from: this.opts.fromNumber, to, text: body });
      const msg = resp.messages?.[0];
      const id = msg?.["message-id"] ?? msg?.messageId ?? "";
      if (msg?.status !== undefined && msg.status !== "0") {
        return {
          ok: false,
          error: { code: "send_failed", message: `Vonage returned status=${msg.status}` },
        };
      }
      return { ok: true, messageId: id };
    } catch (err) {
      return mapVonageError(err);
    }
  }
}

interface VonageRestError {
  status?: number;
  response?: { status?: number };
  message?: string;
}

function mapVonageError(err: unknown): SendResult {
  const e = err as VonageRestError;
  const status = e.status ?? e.response?.status ?? 0;
  if (status === 429)
    return { ok: false, error: { code: "rate_limit", message: e.message ?? "Vonage rate limit" } };
  if (status === 401 || status === 403) {
    return {
      ok: false,
      error: { code: "permission_denied", message: e.message ?? "Vonage auth error" },
    };
  }
  return {
    ok: false,
    error: {
      code: "send_failed",
      message: e.message ?? (err instanceof Error ? err.message : String(err)),
    },
  };
}
