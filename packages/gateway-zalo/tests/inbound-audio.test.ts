/**
 * An inbound Zalo OA audio message as `event.audio` (row H-2).
 *
 * The fixture is the documented example payload of "Sự kiện người dùng gửi tin nhắn"
 * (https://developers.zalo.me/docs/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan,
 * rendered from https://stc-developers.zdn.vn/docs/v2/official-account/webhook/tin-nhan/su-kien-nguoi-dung-gui-tin-nhan?lang=vi,
 * read 2026-12-03): its `app_id`, `sender`, `user_id_by_app`, `recipient`, `msg_id` and
 * `timestamp`, with `event_name` `user_send_audio` and the `attachments` example of section
 * "4. Tin nhắn âm thanh". The `audio/amr` media type comes from that example URL's `.amr`
 * extension; the event names no media type. The media host is answered in-process.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { computeZaloSignature, ZaloAdapter, type ZaloMediaFetch } from "../src/index.js";

const APP = "360846524940903967";
const SECRET = "oa-secret";
const TOKEN = "oa-access-token";
const AUDIO_URL = "http://f1.voice.talk.zdn.vn/507667510983167001/7e00789a51e4b9bae0f5.amr";
const AMR = new Uint8Array([0x23, 0x21, 0x41, 0x4d, 0x52, 0x0a, 1, 2]);

/** The documented example payload, as an audio message. */
function audioPayload(url: string = AUDIO_URL): Record<string, unknown> {
  return {
    app_id: APP,
    sender: { id: "246845883529197922" },
    user_id_by_app: "552177279717587730",
    recipient: { id: "388613280878808645" },
    event_name: "user_send_audio",
    message: {
      msg_id: "96d3cdf3af150460909",
      attachments: [{ payload: { url }, type: "audio" }],
    },
    timestamp: "154390853474",
  };
}

/** The documented example payload as it is, a text message. */
const TEXT_PAYLOAD = {
  app_id: APP,
  sender: { id: "246845883529197922" },
  user_id_by_app: "552177279717587730",
  recipient: { id: "388613280878808645" },
  event_name: "user_send_text",
  message: { text: "message", msg_id: "96d3cdf3af150460909" },
  timestamp: "154390853474",
};

function mediaHost(answer: () => Response = () => new Response(AMR as Uint8Array<ArrayBuffer>)) {
  const requests: Array<{ url: string; headers: unknown }> = [];
  const mediaFetch: ZaloMediaFetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    return answer();
  };
  return { requests, mediaFetch };
}

/** An adapter subscribed to a handler, and the events the handler received. */
function adapterWith(mediaFetch: ZaloMediaFetch) {
  const adapter = new ZaloAdapter({
    appId: APP,
    oaSecretKey: SECRET,
    accessToken: TOKEN,
    mediaFetch,
  });
  const received: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    received.push(event);
  });
  return { adapter, received };
}

async function deliver(payload: object, mediaFetch: ZaloMediaFetch) {
  const { adapter, received } = adapterWith(mediaFetch);
  const body = JSON.stringify(payload);
  const ts = String((payload as { timestamp: string }).timestamp);
  const answer = await adapter.handleWebhook(
    body,
    `mac=${computeZaloSignature(APP, body, ts, SECRET)}`,
  );
  return { answer, received };
}

async function readError(event: MessageEvent | undefined): Promise<InboundAudioReadError> {
  const error = await event?.audio?.read().catch((err: unknown) => err);
  expect(error).toBeInstanceOf(InboundAudioReadError);
  return error as InboundAudioReadError;
}

describe("an inbound Zalo OA audio message", () => {
  it("reaches the handler with empty text and event.audio, with nothing downloaded yet", async () => {
    const host = mediaHost();

    const { answer, received } = await deliver(audioPayload(), host.mediaFetch);

    expect(answer.status).toBe(200);
    expect(received).toHaveLength(1);
    expect(received[0]?.text).toBe("");
    expect(received[0]?.audio).toMatchObject({ mediaType: "audio/amr", durationSeconds: 0 });
    expect(host.requests).toEqual([]);
  });

  it("downloads the documented http URL once, with no credential", async () => {
    const host = mediaHost();
    const { received } = await deliver(audioPayload(), host.mediaFetch);

    expect(await received[0]?.audio?.read()).toEqual(AMR);
    expect(await received[0]?.audio?.read()).toEqual(AMR);

    expect(host.requests).toHaveLength(1);
    expect(host.requests[0]?.url).toBe(AUDIO_URL);
    expect(host.requests[0]?.headers).toBeUndefined();
    expect(JSON.stringify(host.requests)).not.toContain(TOKEN);
  });

  it("refuses a URL on a host outside zdn.vn with untrusted_host and sends nothing", async () => {
    const host = mediaHost();
    const { received } = await deliver(
      audioPayload("https://zdn.vn.attacker.example/a.amr"),
      host.mediaFetch,
    );

    const error = await readError(received[0]);

    expect(error.reason).toBe("untrusted_host");
    expect(error.message).not.toContain("attacker");
    expect(host.requests).toEqual([]);
  });

  it("rejects with the status code when the media host refuses", async () => {
    const host = mediaHost(() => new Response("gone", { status: 404 }));
    const { received } = await deliver(audioPayload(), host.mediaFetch);

    const error = await readError(received[0]);

    expect(error.reason).toBe("download_status_404");
    expect(error.message).not.toContain("zdn.vn");
  });

  it("rejects a body over 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const host = mediaHost(() => new Response(big as Uint8Array<ArrayBuffer>));
    const { received } = await deliver(audioPayload(), host.mediaFetch);

    expect((await readError(received[0])).reason).toBe("too_large");
  });

  it("leaves a text message unchanged, with no audio", async () => {
    const host = mediaHost();

    const { received } = await deliver(TEXT_PAYLOAD, host.mediaFetch);

    expect(received[0]?.text).toBe("message");
    expect(received[0]?.audio).toBeUndefined();
  });

  it("still acknowledges an image message without dispatching it", async () => {
    const host = mediaHost();
    const image = {
      ...audioPayload(),
      event_name: "user_send_image",
      message: {
        msg_id: "96d3cdf3af150460909",
        attachments: [{ payload: { url: AUDIO_URL }, type: "image" }],
      },
    };

    const { answer, received } = await deliver(image, host.mediaFetch);

    expect(answer).toEqual({ status: 200, reason: "not a text message" });
    expect(received).toEqual([]);
  });
});
