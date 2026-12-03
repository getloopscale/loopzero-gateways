/**
 * A Cloud API voice note or audio file as `event.audio` (row H-2).
 *
 * The webhook's audio message follows Meta's reference (Cloud API webhooks, "audio" messages,
 * https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/reference/messages/audio, read
 * 2026-12-02), including its example values. The media lookup answer follows the Media reference
 * ("Get media URL", https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media):
 * `{ messaging_product, url, mime_type, sha256, file_size, id }`. Meta is answered in-process.
 */

import * as crypto from "node:crypto";

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { WhatsAppAdapter } from "../src/adapter.js";
import { WhatsAppCloudBackend } from "../src/backend/cloud/index.js";
import { isTrustedMediaUrl } from "../src/backend/cloud/read-media.js";
import type { MetaIncomingAudio, MetaWebhookEnvelope } from "../src/backend/cloud/types.js";
import { normalizeInboundMessages } from "../src/backend/cloud/webhook.js";
import type { WhatsAppInboundEvent } from "../src/backend-types.js";

const APP_SECRET = "audio-test-secret";
const ACCESS_TOKEN = "cloud-access-token-for-tests";
const OPUS = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 9, 9]);
const MEDIA_URL = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1338";

/** The Media reference's "Get media URL" answer. */
interface MetaMediaUrlResponse {
  readonly messaging_product: "whatsapp";
  readonly url: string;
  readonly mime_type: string;
  readonly sha256: string;
  readonly file_size: string;
  readonly id: string;
}

/** Meta's example `audio` object, without the `url` its gradual rollout may leave out. */
const VOICE: MetaIncomingAudio = {
  mime_type: "audio/ogg; codecs=opus",
  sha256: "wvqXMe6n7n1W0zphvLPoLj+s/NtKqmr3zZ7YzTP7xFI=",
  id: "1908647269898587",
  voice: true,
};

function envelopeWith(audio: MetaIncomingAudio | Record<string, unknown>): MetaWebhookEnvelope {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "102290129340398",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550783881", phone_number_id: "PNID" },
              contacts: [{ profile: { name: "Sheena Nelson" }, wa_id: "16505551234" }],
              messages: [
                {
                  from: "16505551234",
                  id: "wamid.HBgLMTY1MDM4Nzk0MzkVAgASGBQzQTRBNjU5OUFFRTAzODEwMTQ0RgA=",
                  timestamp: "1744344496",
                  type: "audio",
                  audio: audio as MetaIncomingAudio,
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** Meta's Graph API and media host, in-process. */
function fakeMeta(
  options: { lookup?: () => Response; download?: () => Response; mediaUrl?: string } = {},
) {
  const requests: Array<{ url: string; authorization: string | undefined }> = [];
  const fetchImpl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    requests.push({ url, authorization: headers.authorization });
    if (url.startsWith("https://graph.facebook.com/v18.0/1908647269898587")) {
      if (options.lookup !== undefined) return options.lookup();
      const body: MetaMediaUrlResponse = {
        messaging_product: "whatsapp",
        url: options.mediaUrl ?? MEDIA_URL,
        mime_type: "audio/ogg",
        sha256: VOICE.sha256 as string,
        file_size: String(OPUS.length),
        id: VOICE.id,
      };
      return new Response(JSON.stringify(body), { status: 200 });
    }
    if (options.download !== undefined) return options.download();
    return new Response(OPUS as Uint8Array<ArrayBuffer>, { status: 200 });
  };
  const backend = new WhatsAppCloudBackend({
    accessToken: ACCESS_TOKEN,
    phoneNumberId: "PNID",
    appSecret: APP_SECRET,
    fetch: fetchImpl as typeof fetch,
  });
  return { requests, backend };
}

function only(events: readonly WhatsAppInboundEvent[]): WhatsAppInboundEvent {
  expect(events).toHaveLength(1);
  return events[0] as WhatsAppInboundEvent;
}

describe("a Cloud API audio message", () => {
  it("becomes an inbound event with empty text and event.audio, before any request", () => {
    const { backend, requests } = fakeMeta();

    const inbound = only(normalizeInboundMessages(envelopeWith(VOICE), backend.mediaSource));

    expect(inbound.text).toBe("");
    expect(inbound.audio?.mediaType).toBe("audio/ogg; codecs=opus");
    expect(requests).toEqual([]);
  });

  it("reads the bytes once: the media URL lookup, then the download, both with the token", async () => {
    const { backend, requests } = fakeMeta();
    const inbound = only(normalizeInboundMessages(envelopeWith(VOICE), backend.mediaSource));

    expect(await inbound.audio?.read()).toEqual(OPUS);
    expect(await inbound.audio?.read()).toEqual(OPUS);

    expect(requests.map((r) => r.url)).toEqual([
      "https://graph.facebook.com/v18.0/1908647269898587",
      MEDIA_URL,
    ]);
    expect(requests.every((r) => r.authorization === `Bearer ${ACCESS_TOKEN}`)).toBe(true);
  });

  it("downloads straight from the webhook's url when Meta sends one", async () => {
    const { backend, requests } = fakeMeta();
    const inbound = only(
      normalizeInboundMessages(envelopeWith({ ...VOICE, url: MEDIA_URL }), backend.mediaSource),
    );

    await inbound.audio?.read();

    expect(requests.map((r) => r.url)).toEqual([MEDIA_URL]);
  });

  it("refuses a media URL off Meta's hosts with untrusted_host and sends it no token", async () => {
    const { backend, requests } = fakeMeta({ mediaUrl: "https://attacker.example/steal" });
    const inbound = only(normalizeInboundMessages(envelopeWith(VOICE), backend.mediaSource));

    const error = await inbound.audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("untrusted_host");
    expect(requests.map((r) => r.url)).not.toContain("https://attacker.example/steal");
  });

  it("rejects with media_lookup_status_<code> when the lookup is refused, never naming the token", async () => {
    const { backend } = fakeMeta({ lookup: () => new Response("{}", { status: 401 }) });
    const inbound = only(normalizeInboundMessages(envelopeWith(VOICE), backend.mediaSource));

    const error = await inbound.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("media_lookup_status_401");
    expect((error as Error).message).not.toContain(ACCESS_TOKEN);
  });

  it("rejects with media_lookup_no_url when the lookup answer has no url", async () => {
    const { backend } = fakeMeta({ lookup: () => new Response("{}", { status: 200 }) });
    const inbound = only(normalizeInboundMessages(envelopeWith(VOICE), backend.mediaSource));

    const error = await inbound.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("media_lookup_no_url");
  });

  it("rejects with too_large when the download passes 20 MiB", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { backend } = fakeMeta({ download: () => new Response(big as Uint8Array<ArrayBuffer>) });
    const inbound = only(normalizeInboundMessages(envelopeWith(VOICE), backend.mediaSource));

    const error = await inbound.audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("skips an audio message when no media source is given", () => {
    expect(normalizeInboundMessages(envelopeWith(VOICE))).toEqual([]);
  });

  it("reaches the adapter's handler with event.audio through the signed webhook path", async () => {
    const { backend } = fakeMeta();
    const adapter = new WhatsAppAdapter(backend);
    const received: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      received.push(event);
    });
    const body = JSON.stringify(envelopeWith(VOICE));
    const signature = `sha256=${crypto.createHmac("sha256", APP_SECRET).update(body).digest("hex")}`;

    expect(await backend.handleWebhookPayload(body, signature)).toBe(true);

    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("");
    expect(await received[0]?.audio?.read()).toEqual(OPUS);
  });

  it("carries event.audio from toDeliverableEvents, which reads the backend's mediaSource", async () => {
    const { backend } = fakeMeta();
    const adapter = new WhatsAppAdapter(backend);

    const events = adapter.toDeliverableEvents(envelopeWith(VOICE));

    expect(await events[0]?.audio?.read()).toEqual(OPUS);
  });
});

describe("the Cloud audio webhook shape", () => {
  it("refuses a body whose audio object has no string id", async () => {
    const { backend } = fakeMeta();
    const body = JSON.stringify(envelopeWith({ ...VOICE, id: 42 }));
    const signature = `sha256=${crypto.createHmac("sha256", APP_SECRET).update(body).digest("hex")}`;

    expect(await backend.handleWebhookPayload(body, signature)).toBe("unreadable_body");
  });
});

describe("isTrustedMediaUrl", () => {
  it.each([
    ["https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1", true],
    ["https://mmg.whatsapp.net/v/t62/abc", true],
    ["http://lookaside.fbsbx.com/x", false],
    ["https://fbsbx.com.attacker.example/x", false],
    ["not a url", false],
  ])("answers %s with %s", (url, expected) => {
    expect(isTrustedMediaUrl(url)).toBe(expected);
  });
});
