/**
 * Mattermost — an audio file a person posts reaches the handler as `event.audio` (row H-2).
 *
 * Runs against the server `pnpm --filter loopzero-gateway-integration mattermost:up` boots, under
 * the same gate as the rest of this folder (`INTEGRATION_LIVE=1` and the MATTERMOST_* variables
 * the bootstrap writes). The probe account uploads a WAV through `POST /api/v4/files` and posts it;
 * the adapter receives the post over its websocket and must hand the handler an `audio` whose
 * `read()` answers the uploaded bytes, fetched with the bot's token from `GET /api/v4/files/<id>`.
 */

import { type BaseMessageEvent, InboundAudioReadError } from "loopzero-gateway";
import { MattermostAdapter } from "loopzero-gateway-mattermost";
import { expect, it } from "vitest";

import { required, runMarker } from "../../src/credentials.js";
import { describeLiveInbound, waitFor } from "../../src/harness.js";
import { platformById } from "../../src/platforms.js";

const MATTERMOST = platformById("mattermost");

/** A quarter second of an 8 kHz, 8-bit mono sine: a real, playable WAV built without a tool. */
function sineWav(): Uint8Array<ArrayBuffer> {
  const sampleRate = 8000;
  const samples = sampleRate / 4;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  ascii(36, "data");
  view.setUint32(40, samples, true);
  for (let i = 0; i < samples; i += 1) {
    bytes[44 + i] = Math.round(128 + 100 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
  }
  return bytes;
}

/** Upload `wav` and post it as the probe account; the new post's id. */
async function postAudioAsProbe(channelId: string, message: string, wav: Uint8Array<ArrayBuffer>) {
  const base = required("MATTERMOST_BASE_URL");
  const asProbe = { authorization: `Bearer ${required("MATTERMOST_TEST_SENDER_TOKEN")}` };
  const form = new FormData();
  form.append("channel_id", channelId);
  form.append("files", new File([wav], "voice-note.wav", { type: "audio/wav" }));
  const upload = await fetch(`${base}/api/v4/files`, {
    method: "POST",
    headers: asProbe,
    body: form,
  });
  expect(upload.status, "upload the audio file").toBe(201);
  const { file_infos } = (await upload.json()) as { file_infos: Array<{ id: string }> };
  const posted = await fetch(`${base}/api/v4/posts`, {
    method: "POST",
    headers: { ...asProbe, "content-type": "application/json" },
    body: JSON.stringify({ channel_id: channelId, message, file_ids: [file_infos[0]?.id] }),
  });
  expect(posted.status, "post the message").toBe(201);
  return ((await posted.json()) as { id: string }).id;
}

/** An adapter listening on the test channel, and the events it received. */
async function listening() {
  const adapter = new MattermostAdapter({
    baseUrl: required("MATTERMOST_BASE_URL"),
    accessToken: required("MATTERMOST_ACCESS_TOKEN"),
    requireMention: false,
  });
  const seen: BaseMessageEvent[] = [];
  adapter.onInbound(async (event) => {
    seen.push(event as BaseMessageEvent);
  });
  expect(await adapter.connect()).toBe(true);
  // Let the websocket finish its handshake, so the post is carried by the live socket.
  await new Promise((r) => setTimeout(r, 2_000));
  return { adapter, seen };
}

describeLiveInbound(MATTERMOST, "inbound audio", () => {
  it("hands the handler a posted audio file as event.audio whose read() returns the uploaded bytes", async () => {
    const { adapter, seen } = await listening();
    const wav = sineWav();
    const marker = runMarker();
    try {
      await postAudioAsProbe(required("MATTERMOST_TEST_CHANNEL_ID"), `${marker} voice`, wav);
      const event = await waitFor(() => seen.find((entry) => entry.text.includes(marker)), {
        timeoutMs: 30_000,
        label: `an inbound message containing ${marker}`,
      });
      expect(event.audio?.mediaType).toMatch(/^audio\/(x-)?wav$/);
      expect(event.audio?.size).toBe(wav.length);
      expect(event.files).toBeUndefined();
      expect([...((await event.audio?.read()) ?? [])]).toEqual([...wav]);
    } finally {
      await adapter.disconnect();
    }
  }, 90_000);

  it("rejects read() with InboundAudioReadError, never the token, once the post is deleted", async () => {
    const { adapter, seen } = await listening();
    const marker = runMarker();
    const base = required("MATTERMOST_BASE_URL");
    try {
      const postId = await postAudioAsProbe(
        required("MATTERMOST_TEST_CHANNEL_ID"),
        `${marker} deleted voice`,
        sineWav(),
      );
      const event = await waitFor(() => seen.find((entry) => entry.text.includes(marker)), {
        timeoutMs: 30_000,
        label: `an inbound message containing ${marker}`,
      });
      // Nothing was downloaded on arrival, so deleting the post now is what the read meets.
      const deleted = await fetch(`${base}/api/v4/posts/${postId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${required("MATTERMOST_TEST_SENDER_TOKEN")}` },
      });
      expect(deleted.status, "delete the post").toBe(200);
      const error = await event.audio?.read().then(
        () => undefined,
        (cause: unknown) => cause,
      );
      expect(error).toBeInstanceOf(InboundAudioReadError);
      expect((error as InboundAudioReadError).reason).toMatch(/^download_status_4\d\d$/);
      expect((error as Error).message).not.toContain(required("MATTERMOST_ACCESS_TOKEN"));
    } finally {
      await adapter.disconnect();
    }
  }, 90_000);
});
