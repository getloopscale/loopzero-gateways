/**
 * Mattermost — live tests against a real server, booted for the run.
 *
 * Mattermost is self-hosted software, so a real server IS the platform, the same
 * way it is for Matrix. Nothing here needs a credential from anyone: the
 * bootstrap creates the instance, the accounts, the team and the channel, and
 * `mattermost:down` destroys all of it.
 *
 * What that does NOT cover is Mattermost Cloud's own configuration — an
 * enterprise instance with different permission defaults could behave
 * differently, and this suite would not know.
 *
 * The interesting half is inbound. Mattermost delivers over a WEBSOCKET the
 * adapter opens, so a round trip runs unattended, and the thing worth asserting
 * is that the socket survives long enough to carry a message posted after it
 * came up.
 */

import type { BaseMessageEvent } from "loopzero-gateway";
import { MattermostAdapter } from "loopzero-gateway-mattermost";
import { expect, it } from "vitest";

import { optional, required, runMarker } from "../../src/credentials.js";
import { describeLive, describeLiveInbound, waitFor } from "../../src/harness.js";
import { platformById } from "../../src/platforms.js";

const MATTERMOST = platformById("mattermost");

function makeAdapter(overrides: Record<string, unknown> = {}): MattermostAdapter {
  return new MattermostAdapter({
    baseUrl: required("MATTERMOST_BASE_URL"),
    accessToken: required("MATTERMOST_ACCESS_TOKEN"),
    // The channel exists for this and nothing else, so every message in it is
    // for the bot. The mention filter is already covered by the unit suite.
    requireMention: false,
    ...overrides,
  });
}

/** Post as the probe account — an identity that is not the bot. */
async function postAsProbe(channelId: string, message: string) {
  const res = await fetch(`${required("MATTERMOST_BASE_URL")}/api/v4/posts`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${required("MATTERMOST_TEST_SENDER_TOKEN")}`,
    },
    body: JSON.stringify({ channel_id: channelId, message }),
  });
  return { ok: res.ok, status: res.status };
}

describeLive(
  MATTERMOST,
  "authentication",
  () => {
    it("connects to the real server with a valid personal access token", async () => {
      const adapter = makeAdapter();
      try {
        expect(await adapter.connect()).toBe(true);
      } finally {
        await adapter.disconnect();
      }
    }, 45_000);

    it("returns false rather than throwing on a token the server rejects", async () => {
      // Worth having against a real server: this is the assertion that caught
      // MatrixAdapter reporting success for a rejected token, because its SDK
      // starts syncing asynchronously and never surfaces the 401 to connect().
      const adapter = makeAdapter({ accessToken: "not-a-real-token" });
      try {
        expect(await adapter.connect()).toBe(false);
      } finally {
        await adapter.disconnect();
      }
    }, 45_000);
  },
  { sends: false },
);

describeLive(MATTERMOST, "outbound", () => {
  it("delivers a message to the test channel and returns its post id", async () => {
    const adapter = makeAdapter();
    const marker = runMarker();
    try {
      await adapter.connect();
      const result = await adapter.sendMessage({
        channel: { id: required("MATTERMOST_TEST_CHANNEL_ID"), type: "group" },
        text: `${marker} outbound ok`,
      });
      expect(result.ok, JSON.stringify(result.error)).toBe(true);
      expect(result.messageId).toBeDefined();
    } finally {
      await adapter.disconnect();
    }
  }, 45_000);

  it("splits past Mattermost's 16383-char cap into parts the server accepts", async () => {
    // Mattermost's limit is far higher than Slack's or Discord's, and it is
    // measured in RUNES rather than bytes. A splitter tuned to the wrong number
    // produces posts the API rejects, and only the server says which.
    const adapter = makeAdapter();
    const marker = runMarker();
    try {
      await adapter.connect();
      const result = await adapter.sendMessage({
        channel: { id: required("MATTERMOST_TEST_CHANNEL_ID"), type: "group" },
        text: `${marker} ${"paragraph.\n\n".repeat(2000)}`,
      });
      expect(result.ok, JSON.stringify(result.error)).toBe(true);
    } finally {
      await adapter.disconnect();
    }
  }, 90_000);

  it("delivers an image and an audio clip as files of one post, byte for byte", async () => {
    // The upload is multipart and the post only names file ids, so nothing short of
    // reading the files back from the server shows the bytes arrived under the right type.
    const adapter = makeAdapter();
    const marker = runMarker();
    // A 1x1 PNG and the first bytes of an Ogg stream: the server stores what it is given.
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const ogg = Uint8Array.from([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]);
    const base = required("MATTERMOST_BASE_URL");
    const asBot = { authorization: `Bearer ${required("MATTERMOST_ACCESS_TOKEN")}` };
    try {
      await adapter.connect();
      const result = await adapter.sendMessage({
        channel: { id: required("MATTERMOST_TEST_CHANNEL_ID"), type: "group" },
        text: `${marker} with files`,
        attachments: [
          { kind: "image", mediaType: "image/png", data: png, filename: "pixel.png" },
          { kind: "audio", mediaType: "audio/ogg", data: ogg, filename: "clip.ogg" },
        ],
      });
      expect(result.ok, JSON.stringify(result.error)).toBe(true);

      const post = (await (
        await fetch(`${base}/api/v4/posts/${result.messageId}`, { headers: asBot })
      ).json()) as {
        message: string;
        file_ids?: string[];
      };
      expect(post.message).toBe(`${marker} with files`);
      expect(post.file_ids).toHaveLength(2);
      const stored = await Promise.all(
        (post.file_ids ?? []).map(async (id) => {
          const info = (await (
            await fetch(`${base}/api/v4/files/${id}/info`, { headers: asBot })
          ).json()) as {
            name: string;
            mime_type: string;
          };
          const bytes = new Uint8Array(
            await (await fetch(`${base}/api/v4/files/${id}`, { headers: asBot })).arrayBuffer(),
          );
          return { name: info.name, mime: info.mime_type, bytes: [...bytes] };
        }),
      );
      // Compared by name: the server returned the two ids of one post in either order across runs.
      expect(stored.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: "clip.ogg", mime: "audio/ogg", bytes: [...ogg] },
        { name: "pixel.png", mime: "image/png", bytes: [...png] },
      ]);
    } finally {
      await adapter.disconnect();
    }
  }, 60_000);

  it("maps a channel the bot is not in into a structured error", async () => {
    const adapter = makeAdapter();
    try {
      await adapter.connect();
      const result = await adapter.sendMessage({
        channel: { id: "0000000000000000000000000a", type: "group" },
        text: "this channel does not exist",
      });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBeDefined();
      expect(result.error?.message.length ?? 0).toBeGreaterThan(0);
    } finally {
      await adapter.disconnect();
    }
  }, 45_000);

  it("refuses empty text without calling the server", async () => {
    const adapter = makeAdapter();
    try {
      await adapter.connect();
      const result = await adapter.sendMessage({
        channel: { id: required("MATTERMOST_TEST_CHANNEL_ID"), type: "group" },
        text: "",
      });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("empty_text");
    } finally {
      await adapter.disconnect();
    }
  }, 45_000);
});

describeLiveInbound(MATTERMOST, "inbound round trip", () => {
  it("receives, over the websocket, a message posted by the probe account", async () => {
    // The sender is a second account. Like every platform in this suite,
    // messages the bot posted itself are filtered before a handler sees them —
    // three platforms taught that lesson the hard way before this one.
    const senderToken = optional("MATTERMOST_TEST_SENDER_TOKEN");
    if (senderToken === undefined) {
      expect
        .soft(senderToken, "run `pnpm --filter loopzero-gateway-integration mattermost:up` first")
        .toBeUndefined();
      return;
    }

    const adapter = makeAdapter();
    const channelId = required("MATTERMOST_TEST_CHANNEL_ID");
    const marker = runMarker();
    const seen: string[] = [];

    try {
      adapter.onInbound(async (event) => {
        seen.push(event.text);
      });
      await adapter.connect();

      // Let the websocket finish its handshake, so what follows is genuinely
      // carried by the live socket rather than by a backfill.
      await new Promise((r) => setTimeout(r, 2_000));

      const posted = await postAsProbe(channelId, `${marker} inbound probe`);
      expect(posted.ok, `HTTP ${posted.status}`).toBe(true);

      const received = await waitFor(() => seen.find((t) => t.includes(marker)), {
        timeoutMs: 30_000,
        label: `an inbound message containing ${marker}`,
      });
      expect(received.length).toBeGreaterThan(marker.length);
    } finally {
      await adapter.disconnect();
    }
  }, 90_000);

  it("hands the handler an image the probe account posted, and reads its bytes", async () => {
    // The websocket frame names the file; the bytes are a second, authenticated request the
    // adapter makes only when asked. Both halves need the real server to be believed.
    const adapter = makeAdapter();
    const channelId = required("MATTERMOST_TEST_CHANNEL_ID");
    const base = required("MATTERMOST_BASE_URL");
    const asProbe = { authorization: `Bearer ${required("MATTERMOST_TEST_SENDER_TOKEN")}` };
    const marker = runMarker();
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    // Typed by the base event: the unit suite of this package registers a platform whose event
    // does not extend it, which widens `MessageEvent` here.
    const readAll = (event: BaseMessageEvent) =>
      Promise.all(
        (event.images ?? []).map(async (image) => ({
          mediaType: image.mediaType,
          filename: image.filename,
          bytes: [...(await image.read())],
        })),
      );
    const seen: Array<{ text: string; images: Awaited<ReturnType<typeof readAll>> }> = [];

    try {
      adapter.onInbound(async (event) => {
        seen.push({ text: event.text, images: await readAll(event as BaseMessageEvent) });
      });
      await adapter.connect();
      await new Promise((r) => setTimeout(r, 2_000));

      const form = new FormData();
      form.append("channel_id", channelId);
      form.append("files", new File([png], "probe.png", { type: "image/png" }));
      const upload = (await (
        await fetch(`${base}/api/v4/files`, { method: "POST", headers: asProbe, body: form })
      ).json()) as { file_infos: Array<{ id: string }> };
      const posted = await fetch(`${base}/api/v4/posts`, {
        method: "POST",
        headers: { ...asProbe, "content-type": "application/json" },
        body: JSON.stringify({
          channel_id: channelId,
          message: `${marker} with a picture`,
          file_ids: [upload.file_infos[0]?.id],
        }),
      });
      expect(posted.ok, `HTTP ${posted.status}`).toBe(true);

      const received = await waitFor(() => seen.find((entry) => entry.text.includes(marker)), {
        timeoutMs: 30_000,
        label: `an inbound message containing ${marker}`,
      });
      expect(received.images).toEqual([
        { mediaType: "image/png", filename: "probe.png", bytes: [...png] },
      ]);
    } finally {
      await adapter.disconnect();
    }
  }, 90_000);
});
