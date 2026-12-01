/**
 * End-to-end encryption: the adapter starts matrix-js-sdk's Rust crypto on an on-disk store and
 * handles the messages the SDK decrypts. The SDK client is a fake built here; the live round trip
 * against a homeserver is in `integration/tests/matrix/encryption.test.ts`.
 */

import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageEvent } from "loopzero-gateway";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MatrixAdapter } from "../src/adapter.js";
import { cryptoDatabasePrefix, type RustCryptoArgs } from "../src/encryption.js";
import { ConfigurationError } from "../src/errors.js";
import type { MatrixAdapterOptions, MatrixEventLike, MatrixRoomLike } from "../src/types.js";

type Listener = (...args: unknown[]) => void;

interface FakeClient {
  readonly config: Record<string, unknown>;
  readonly cryptoArgs: RustCryptoArgs[];
  readonly sent: Array<{ roomId: string; text: string }>;
  started: number;
  stopped: number;
  initError?: Error;
  syncState: string;
  emit(event: string, ...args: unknown[]): void;
}

/** A fake of the matrix-js-sdk client members the adapter uses, with crypto. */
function fakeClient(config: Record<string, unknown>, deviceId: string | undefined): FakeClient {
  const listeners = new Map<string, Listener[]>();
  const fake = {
    config,
    cryptoArgs: [] as RustCryptoArgs[],
    sent: [] as Array<{ roomId: string; text: string }>,
    started: 0,
    stopped: 0,
    initError: undefined as Error | undefined,
    syncState: "PREPARED",
    emit(event: string, ...args: unknown[]) {
      for (const l of listeners.get(event) ?? []) l(...args);
    },
    on(event: string, l: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), l]);
    },
    off(event: string, l: Listener) {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((x) => x !== l),
      );
    },
    async whoami() {
      return deviceId === undefined
        ? { user_id: "@bot:example.org" }
        : { user_id: "@bot:example.org", device_id: deviceId };
    },
    async initRustCrypto(args: RustCryptoArgs) {
      if (fake.initError !== undefined) throw fake.initError;
      fake.cryptoArgs.push(args);
    },
    async startClient() {
      fake.started += 1;
      // "HELD" leaves the first sync to the test, which emits it when it chooses.
      if (fake.syncState !== "HELD") queueMicrotask(() => fake.emit("sync", fake.syncState));
    },
    stopClient() {
      fake.stopped += 1;
    },
    async sendTextMessage(roomId: string, text: string) {
      fake.sent.push({ roomId, text });
      return { event_id: `$e${fake.sent.length}` };
    },
    async getRoomIdForAlias(alias: string) {
      return { room_id: alias };
    },
    getRoom(roomId: string): MatrixRoomLike {
      return { roomId, getJoinedMemberCount: () => 2 };
    },
    isRoomEncrypted() {
      return true;
    },
    getUserId() {
      return "@bot:example.org";
    },
  };
  return fake;
}

const STORE_KEY = new Uint8Array(32).fill(7);

function encryptingAdapter(
  options: Partial<MatrixAdapterOptions> & { deviceId?: string | undefined } = {},
): { adapter: MatrixAdapter; clients: FakeClient[]; installed: string[] } {
  const clients: FakeClient[] = [];
  const installed: string[] = [];
  const deviceId = "deviceId" in options ? options.deviceId : "DEVICE1";
  const adapter = new MatrixAdapter({
    homeserverUrl: "https://matrix.example.org",
    accessToken: "syt_token",
    userId: "@bot:example.org",
    encryption: { storeDir: "/var/lib/bot/crypto", storageKey: STORE_KEY },
    __clientFactory: (cfg) => {
      const client = fakeClient(cfg as Record<string, unknown>, deviceId);
      clients.push(client);
      return client;
    },
    __installCryptoStore: async (dir) => {
      installed.push(dir);
    },
    ...options,
  });
  return { adapter, clients, installed };
}

function decryptedMessage(overrides: Partial<{ id: string; sender: string; ts: number }> = {}) {
  return {
    getId: () => overrides.id ?? "$m1",
    getSender: () => overrides.sender ?? "@alice:example.org",
    getRoomId: () => "!room:example.org",
    getType: () => "m.room.message",
    getContent: () => ({ body: "secret hello", msgtype: "m.text" }),
    getTs: () => overrides.ts ?? Date.now(),
    isDecryptionFailure: () => false,
    decryptionFailureReason: null,
  } satisfies MatrixEventLike;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MatrixAdapter encryption options", () => {
  function codeOf(encryption: MatrixAdapterOptions["encryption"]): string {
    try {
      new MatrixAdapter({
        homeserverUrl: "https://matrix.example.org",
        accessToken: "t",
        userId: "@bot:example.org",
        encryption,
      });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigurationError);
      return (err as ConfigurationError).code;
    }
    throw new Error("expected a ConfigurationError");
  }

  it("refuses an empty storeDir", () => {
    expect(codeOf({ storeDir: "" })).toBe("encryption_store_dir_required");
  });

  it("refuses a storageKey that is not 32 bytes", () => {
    expect(codeOf({ storeDir: "/s", storageKey: new Uint8Array(31) })).toBe(
      "encryption_storage_key_invalid",
    );
  });

  it("refuses a storageKey and a storagePassword together", () => {
    expect(codeOf({ storeDir: "/s", storageKey: STORE_KEY, storagePassword: "pw" })).toBe(
      "encryption_key_conflict",
    );
  });
});

describe("MatrixAdapter.connect with encryption", () => {
  it("starts Rust crypto for the token's device on the store in storeDir before syncing", async () => {
    const { adapter, clients, installed } = encryptingAdapter();

    expect(await adapter.connect()).toBe(true);

    const encrypting = clients[1];
    expect(encrypting?.config.deviceId).toBe("DEVICE1");
    expect(installed).toEqual(["/var/lib/bot/crypto"]);
    expect(encrypting?.cryptoArgs).toEqual([
      {
        useIndexedDB: true,
        cryptoDatabasePrefix: cryptoDatabasePrefix("@bot:example.org", "DEVICE1"),
        storageKey: STORE_KEY,
      },
    ]);
    expect(encrypting?.started).toBe(1);
    expect(clients[0]?.started).toBe(0);
    await adapter.disconnect();
  });

  it("answers true only after the first sync, so a send right after connect knows the room's members", async () => {
    const clients: FakeClient[] = [];
    const { adapter } = encryptingAdapter({
      __clientFactory: (cfg) => {
        const client = fakeClient(cfg as Record<string, unknown>, "DEVICE1");
        client.syncState = "HELD";
        clients.push(client);
        return client;
      },
    });
    let settled = false;

    const connecting = adapter.connect().then((ok) => {
      settled = true;
      return ok;
    });
    await vi.waitFor(() => expect(clients[1]?.started).toBe(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    clients[1]?.emit("sync", "SYNCING");
    clients[1]?.emit("sync", "PREPARED");
    expect(await connecting).toBe(true);
    await adapter.disconnect();
  });

  it("throws, and stops the client, when the first sync fails, so a runner can retry", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const clients: FakeClient[] = [];
    const { adapter } = encryptingAdapter({
      __clientFactory: (cfg) => {
        const client = fakeClient(cfg as Record<string, unknown>, "DEVICE1");
        client.syncState = "ERROR";
        clients.push(client);
        return client;
      },
    });

    await expect(adapter.connect()).rejects.toThrow("matrix sync failed before the first sync");

    expect(clients[1]?.stopped).toBe(1);
  });

  it("answers false, without syncing, for an access token that belongs to no device", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { adapter, clients } = encryptingAdapter({ deviceId: undefined });

    expect(await adapter.connect()).toBe(false);

    expect(clients.every((c) => c.started === 0)).toBe(true);
    expect(String(stderr.mock.calls[0]?.[0])).toContain("whoami returned none");
  });

  it("answers false and stops the client when the store does not open", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const clients: FakeClient[] = [];
    const { adapter } = encryptingAdapter({
      __clientFactory: (cfg) => {
        const client = fakeClient(cfg as Record<string, unknown>, "DEVICE1");
        client.initError = new Error("An object failed to be decrypted while unpickling");
        clients.push(client);
        return client;
      },
    });

    expect(await adapter.connect()).toBe(false);

    expect(clients[1]?.stopped).toBe(1);
    expect(clients[1]?.started).toBe(0);
    expect(String(stderr.mock.calls[0]?.[0])).toContain("did not open for device DEVICE1");
  });

  it("answers false when the store cannot be installed, rather than throwing for a retry", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { adapter } = encryptingAdapter({
      __installCryptoStore: async () => {
        throw new ConfigurationError({ code: "indexeddbshim_not_installed" });
      },
    });

    expect(await adapter.connect()).toBe(false);
  });

  it("gives each device its own store name", () => {
    expect(cryptoDatabasePrefix("@bot:example.org", "A")).not.toBe(
      cryptoDatabasePrefix("@bot:example.org", "B"),
    );
    expect(cryptoDatabasePrefix("@bot:example.org", "A")).toMatch(/^loopzero-matrix-[0-9a-f]{24}$/);
  });
});

describe("MatrixAdapter in an encrypted room", () => {
  it("delivers a message the SDK decrypted, once even when the SDK emits it twice", async () => {
    const { adapter, clients } = encryptingAdapter();
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (event) => void seen.push(event));
    await adapter.connect();

    clients[1]?.emit("Event.decrypted", decryptedMessage());
    clients[1]?.emit("Event.decrypted", decryptedMessage());
    await vi.waitFor(() => expect(seen).toHaveLength(1));

    expect(seen[0]?.text).toBe("secret hello");
    expect(seen[0]?.channel.id).toBe("!room:example.org");
    await adapter.disconnect();
  });

  it("ignores its own decrypted messages", async () => {
    const { adapter, clients } = encryptingAdapter();
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (event) => void seen.push(event));
    await adapter.connect();

    clients[1]?.emit("Event.decrypted", decryptedMessage({ sender: "@bot:example.org" }));
    await new Promise((resolve) => setImmediate(resolve));

    expect(seen).toEqual([]);
    await adapter.disconnect();
  });

  it("reports a recent message it could not decrypt once, naming the event, room and reason", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const { adapter, clients } = encryptingAdapter();
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (event) => void seen.push(event));
    await adapter.connect();

    const failure = {
      ...decryptedMessage({ id: "$broken" }),
      getType: () => "m.room.encrypted",
      isDecryptionFailure: () => true,
      decryptionFailureReason: "MEGOLM_UNKNOWN_INBOUND_SESSION_ID",
    };
    clients[1]?.emit("Event.decrypted", failure);
    clients[1]?.emit("Event.decrypted", failure);

    expect(seen).toEqual([]);
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(String(stderr.mock.calls.at(-1)?.[0])).toBe(
      "[gateway-matrix] could not decrypt event $broken in room !room:example.org: MEGOLM_UNKNOWN_INBOUND_SESSION_ID\n",
    );
    await adapter.disconnect();
  });

  it("sends into an encrypted room instead of refusing it", async () => {
    const { adapter, clients } = encryptingAdapter();
    await adapter.connect();

    const result = await adapter.sendMessage({
      channel: { id: "!room:example.org", type: "dm" },
      text: "encrypted reply",
    });

    expect(result).toEqual({ ok: true, messageId: "$e1" });
    expect(clients[1]?.sent).toEqual([{ roomId: "!room:example.org", text: "encrypted reply" }]);
    await adapter.disconnect();
  });

  it("stops handling decrypted messages after disconnect", async () => {
    const { adapter, clients } = encryptingAdapter();
    const seen: MessageEvent[] = [];
    adapter.onInbound(async (event) => void seen.push(event));
    await adapter.connect();
    await adapter.disconnect();

    clients[1]?.emit("Event.decrypted", decryptedMessage());
    await new Promise((resolve) => setImmediate(resolve));

    expect(seen).toEqual([]);
  });
});

describe("installIndexedDbStore", () => {
  /** A fresh module, so the once-per-process store state starts empty. */
  async function freshInstaller() {
    vi.resetModules();
    return (await import("../src/encryption.js")).installIndexedDbStore;
  }

  afterEach(() => {
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
  });

  it("creates storeDir with mode 0700 and points the indexedDB global at it", async () => {
    const install = await freshInstaller();
    const base = await mkdtemp(join(tmpdir(), "matrix-store-"));
    const dir = join(base, "crypto");
    const setGlobalVars = vi.fn((target: typeof globalThis) => {
      (target as { indexedDB?: unknown }).indexedDB = {};
    });

    try {
      await install(dir, async () => setGlobalVars);

      expect(setGlobalVars).toHaveBeenCalledWith(globalThis, {
        checkOrigin: false,
        databaseBasePath: dir,
        deleteDatabaseFiles: false,
      });
      expect((await stat(dir)).mode & 0o777).toBe(0o700);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("refuses a second storeDir in the same process", async () => {
    const install = await freshInstaller();
    const base = await mkdtemp(join(tmpdir(), "matrix-store-"));
    const load = async () => (target: typeof globalThis) => {
      (target as { indexedDB?: unknown }).indexedDB = {};
    };

    try {
      await install(join(base, "one"), load);
      await install(join(base, "one"), load);

      await expect(install(join(base, "two"), load)).rejects.toMatchObject({
        code: "encryption_store_conflict",
      });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("refuses when other code already installed an indexedDB global", async () => {
    const install = await freshInstaller();
    (globalThis as { indexedDB?: unknown }).indexedDB = {};
    const load = vi.fn();

    await expect(install("/tmp/unused", load)).rejects.toMatchObject({
      code: "indexeddb_already_installed",
    });
    expect(load).not.toHaveBeenCalled();
  });
});
