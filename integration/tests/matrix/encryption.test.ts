/**
 * Matrix end-to-end encryption, live against the homeserver `matrix:up` boots.
 *
 * The probe is a second matrix-js-sdk client with its own Rust crypto (in memory, a fresh device
 * per run), because only a client that encrypts can put an encrypted message in a room. It creates
 * an encrypted room with the bot, the bot answers through `GatewayRunner`, and the probe decrypts
 * the answer. The bot is then rebuilt on the same store directory, as a restarted process would be,
 * and must keep its device keys and still decrypt.
 *
 * The bot logs in on a new device for the run, because a store belongs to one device: a fresh
 * store for a device whose keys the server already holds gives that device new keys, which the
 * server and the other members do not accept (observed: every message then fails to decrypt).
 *
 * What it does not cover: device verification and cross-signing (the bot's device is unverified,
 * and messages flow without it), key backup, and federation.
 */

import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GatewayRunner } from "loopzero-gateway";
import { MatrixAdapter } from "loopzero-gateway-matrix";
import * as sdk from "matrix-js-sdk";
import { afterAll, beforeAll, expect, it } from "vitest";

import { optional, required, runMarker } from "../../src/credentials.js";
import { describeLiveInbound, waitFor } from "../../src/harness.js";
import { platformById } from "../../src/platforms.js";

const MATRIX = platformById("matrix");

/** The password `scripts/bootstrap-matrix.ts` registers both accounts with. */
const PASSWORD = "integration-local";

/** A new device for `user`: its access token and device id. */
async function loginNewDevice(
  baseUrl: string,
  user: string,
): Promise<{ accessToken: string; userId: string; deviceId: string }> {
  const login = await sdk.createClient({ baseUrl }).loginRequest({
    type: "m.login.password",
    identifier: { type: "m.id.user", user },
    password: PASSWORD,
  });
  return { accessToken: login.access_token, userId: login.user_id, deviceId: login.device_id };
}

interface Probe {
  readonly client: sdk.MatrixClient;
  readonly received: string[];
  readonly edits: string[];
}

/** Log the probe in on a new device, start its crypto, and record what it decrypts from the bot. */
async function startProbe(baseUrl: string, botUserId: string): Promise<Probe> {
  const login = await loginNewDevice(baseUrl, required("MATRIX_TEST_SENDER_USER_ID"));
  const client = sdk.createClient({ baseUrl, ...login });
  await client.initRustCrypto({ useIndexedDB: false });
  const received: string[] = [];
  const edits: string[] = [];
  client.on(sdk.MatrixEventEvent.Decrypted, (event) => {
    if (event.getSender() !== botUserId || event.isDecryptionFailure()) return;
    const content = event.getContent() as { body?: string; "m.new_content"?: { body?: string } };
    const edited = content["m.new_content"]?.body;
    if (edited !== undefined) edits.push(edited);
    else if (content.body !== undefined) received.push(content.body);
  });
  await new Promise<void>((resolve) => {
    client.once(sdk.ClientEvent.Sync, (state) => {
      if (state === "PREPARED") resolve();
    });
    void client.startClient({ initialSyncLimit: 5 });
  });
  return { client, received, edits };
}

/** An encrypted room the probe creates with the bot in it. */
async function createEncryptedRoom(probe: Probe, botUserId: string): Promise<string> {
  const { room_id: roomId } = await probe.client.createRoom({
    name: `loopzero-e2ee-${runMarker()}`,
    preset: sdk.Preset.PrivateChat,
    invite: [botUserId],
    initial_state: [
      {
        type: "m.room.encryption",
        state_key: "",
        content: { algorithm: "m.megolm.v1.aes-sha2" },
      },
    ],
  });
  return roomId;
}

describeLiveInbound(MATRIX, "end-to-end encryption", () => {
  const baseUrl = optional("MATRIX_HOMESERVER_URL") ?? "";
  const botUserId = optional("MATRIX_USER_ID") ?? "";
  const storageKey = new Uint8Array(randomBytes(32));
  let botToken = "";
  let storeDir = "";
  let probe: Probe | undefined;
  let roomId = "";

  function botAdapter(): MatrixAdapter {
    return new MatrixAdapter({
      homeserverUrl: baseUrl,
      accessToken: botToken,
      userId: botUserId,
      encryption: { storeDir, storageKey },
      acceptInvite: () => true,
    });
  }

  /** A runner whose handler answers `echo: <text>` in the room, as an app built on it would. */
  function echoRunner(adapter: MatrixAdapter): GatewayRunner {
    return new GatewayRunner({
      adapters: [adapter],
      handler: async (event, ctx) => {
        await ctx.reply(`echo: ${event.text}`);
      },
    });
  }

  async function ownDeviceKey(adapter: MatrixAdapter): Promise<string | undefined> {
    const client = adapter.getClient() as unknown as sdk.MatrixClient | undefined;
    return (await client?.getCrypto()?.getOwnDeviceKeys())?.ed25519;
  }

  beforeAll(async () => {
    storeDir = await mkdtemp(join(tmpdir(), "loopzero-matrix-e2ee-"));
    botToken = (await loginNewDevice(baseUrl, botUserId)).accessToken;
    probe = await startProbe(baseUrl, botUserId);
    roomId = await createEncryptedRoom(probe, botUserId);
  }, 60_000);

  afterAll(async () => {
    probe?.client.stopClient();
    if (storeDir !== "") await rm(storeDir, { recursive: true, force: true });
  });

  it("decrypts a message in an encrypted room and answers with an encrypted reply", async () => {
    const activeProbe = probe as Probe;
    const adapter = botAdapter();
    const runner = echoRunner(adapter);
    const marker = runMarker();
    try {
      await runner.start();
      await waitFor(
        () =>
          activeProbe.client.getRoom(roomId)?.getMember(botUserId)?.membership === "join"
            ? true
            : undefined,
        { timeoutMs: 30_000, label: "the bot to join the encrypted room" },
      );

      await activeProbe.client.sendTextMessage(roomId, `${marker} first`);

      const reply = await waitFor(
        () => activeProbe.received.find((body) => body === `echo: ${marker} first`),
        { timeoutMs: 45_000, label: "the probe to decrypt the bot's encrypted reply" },
      );
      expect(reply).toBe(`echo: ${marker} first`);
    } finally {
      await runner.stop();
    }
  }, 120_000);

  it("sends an edit the other member decrypts", async () => {
    const activeProbe = probe as Probe;
    const adapter = botAdapter();
    const marker = runMarker();
    try {
      expect(await adapter.connect()).toBe(true);
      const sent = await adapter.sendMessage({
        channel: { id: roomId, type: "dm" },
        text: `${marker} draft`,
      });
      expect(sent.ok, JSON.stringify(sent.error)).toBe(true);

      const edited = await adapter.editMessage(sent.messageId as string, {
        channel: { id: roomId, type: "dm" },
        text: `${marker} final`,
      });
      expect(edited.ok, JSON.stringify(edited.error)).toBe(true);

      const seen = await waitFor(
        () => activeProbe.edits.find((body) => body === `${marker} final`),
        { timeoutMs: 45_000, label: "the probe to decrypt the bot's edit" },
      );
      expect(seen).toBe(`${marker} final`);
    } finally {
      await adapter.disconnect();
    }
  }, 120_000);

  it("keeps its device keys across a restart on the same store, and still decrypts", async () => {
    const activeProbe = probe as Probe;
    const first = botAdapter();
    expect(await first.connect()).toBe(true);
    const keyBefore = await ownDeviceKey(first);
    await first.disconnect();

    const restarted = botAdapter();
    const runner = echoRunner(restarted);
    const marker = runMarker();
    try {
      await runner.start();
      expect(await ownDeviceKey(restarted)).toBe(keyBefore);

      await activeProbe.client.sendTextMessage(roomId, `${marker} after restart`);

      const reply = await waitFor(
        () => activeProbe.received.find((body) => body === `echo: ${marker} after restart`),
        { timeoutMs: 45_000, label: "an encrypted reply from the restarted bot" },
      );
      expect(reply).toBe(`echo: ${marker} after restart`);
    } finally {
      await runner.stop();
    }
  }, 120_000);
});
