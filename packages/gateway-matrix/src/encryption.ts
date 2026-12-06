/**
 * End-to-end encryption for the Matrix adapter: matrix-js-sdk's Rust crypto (`initRustCrypto`,
 * the `@matrix-org/matrix-sdk-crypto-wasm` stack the SDK maintains), with its IndexedDB store
 * kept on disk in a caller-provided directory.
 *
 * The SDK stores crypto state only in IndexedDB; outside a browser its documented alternative is
 * an in-memory store, which gives the bot new device keys on every start (matrix-js-sdk README,
 * "End-to-end encryption support"). `indexeddbshim` is an IndexedDB implementation for Node over
 * SQLite, so the store, and with it the device identity and its Olm and Megolm sessions, survives
 * a restart. It is an optional peer dependency, loaded only when `encryption` is configured.
 */

import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

import { ConfigurationError } from "./errors.js";

/**
 * How the adapter encrypts. Without it, an encrypted room is refused as before.
 *
 * @public
 */
export interface MatrixEncryptionOptions {
  /**
   * Directory for the crypto store: SQLite files written by `indexeddbshim`, created when missing
   * (mode 0700). Keep it across restarts; losing it gives the bot a new identity that the rooms'
   * other members have to trust again. One process may use one directory.
   */
  readonly storeDir: string;
  /**
   * 32 bytes that encrypt the store. Recommended: the SQLite files are otherwise readable by
   * anyone who can read the directory. Use the same key on every start; a different one makes
   * `connect()` answer `false`.
   */
  readonly storageKey?: Uint8Array;
  /**
   * A password the store key is derived from, instead of `storageKey`. Deriving is deliberately
   * slow (about a second at each connect).
   */
  readonly storagePassword?: string;
}

/** What `initRustCrypto` receives. */
export interface RustCryptoArgs {
  readonly useIndexedDB: true;
  readonly cryptoDatabasePrefix: string;
  readonly storageKey?: Uint8Array;
  readonly storagePassword?: string;
}

/** Fail at construction for an encryption option no connect could use. */
export function validateEncryptionOptions(options: MatrixEncryptionOptions): void {
  if (options.storeDir.length === 0) {
    throw new ConfigurationError({
      code: "encryption_store_dir_required",
      message:
        "gateway-matrix: opts.encryption.storeDir is empty; give a directory to keep the crypto store in",
    });
  }
  if (options.storageKey !== undefined && options.storagePassword !== undefined) {
    throw new ConfigurationError({
      code: "encryption_key_conflict",
      message: "gateway-matrix: opts.encryption takes storageKey or storagePassword, not both",
    });
  }
  if (options.storageKey !== undefined && options.storageKey.length !== 32) {
    throw new ConfigurationError({
      code: "encryption_storage_key_invalid",
      message: `gateway-matrix: opts.encryption.storageKey must be 32 bytes, received ${options.storageKey.length}`,
    });
  }
  if (options.storagePassword !== undefined && options.storagePassword.length === 0) {
    throw new ConfigurationError({
      code: "encryption_storage_password_invalid",
      message: "gateway-matrix: opts.encryption.storagePassword is empty",
    });
  }
}

/**
 * The store name for one device. A store holds one device's keys, so a new device id (a new login)
 * starts a new store rather than reading another device's sessions. Hashed so the name is a safe
 * file name whatever the user id holds.
 */
export function cryptoDatabasePrefix(userId: string, deviceId: string): string {
  const digest = createHash("sha256").update(`${userId}\n${deviceId}`).digest("hex");
  return `loopzero-matrix-${digest.slice(0, 24)}`;
}

/** The arguments `initRustCrypto` takes for `options` and this device. */
export function rustCryptoArgs(
  options: MatrixEncryptionOptions,
  userId: string,
  deviceId: string,
): RustCryptoArgs {
  return {
    useIndexedDB: true,
    cryptoDatabasePrefix: cryptoDatabasePrefix(userId, deviceId),
    ...(options.storageKey !== undefined ? { storageKey: options.storageKey } : {}),
    ...(options.storagePassword !== undefined ? { storagePassword: options.storagePassword } : {}),
  };
}

/**
 * The optional peer that provides the on-disk store is not installed.
 *
 * @public
 */
export class EncryptionStoreNotInstalledError extends ConfigurationError {
  constructor() {
    super({
      code: "indexeddbshim_not_installed",
      message:
        'gateway-matrix: opts.encryption needs the optional peer "indexeddbshim" (Node >=22.18). Run: pnpm add indexeddbshim',
      detail: "indexeddbshim",
    });
  }
}

type SetGlobalVars = (
  target: typeof globalThis,
  config: { checkOrigin: boolean; databaseBasePath: string; deleteDatabaseFiles: boolean },
) => unknown;

/** Load `indexeddbshim`'s installer; a seam so the loader can be replaced in tests. */
export type IndexedDbShimLoader = () => Promise<SetGlobalVars>;

const loadIndexedDbShim: IndexedDbShimLoader = async () => {
  try {
    const mod = (await import("indexeddbshim")) as unknown as { default: SetGlobalVars };
    return mod.default;
  } catch {
    throw new EncryptionStoreNotInstalledError();
  }
};

/** The directory this process's `indexedDB` global writes to, once this module installed it. */
let installedStoreDir: string | undefined;

/**
 * Make `globalThis.indexedDB` write to `storeDir`, once per process.
 *
 * The SDK's crypto reads the global, so the store location is process-wide: a second adapter with
 * another directory, or an `indexedDB` some other code installed, would silently share or replace
 * the store. Both are refused instead.
 *
 * @throws {ConfigurationError} `encryption_store_conflict` for a second directory in one process,
 * `indexeddb_already_installed` when another `indexedDB` global is present, and
 * `indexeddbshim_not_installed` when the optional peer is missing.
 */
export async function installIndexedDbStore(
  storeDir: string,
  load: IndexedDbShimLoader = loadIndexedDbShim,
): Promise<void> {
  const dir = resolve(storeDir);
  if (installedStoreDir !== undefined) {
    if (installedStoreDir === dir) return;
    throw new ConfigurationError({
      code: "encryption_store_conflict",
      message: `gateway-matrix: this process already keeps its Matrix crypto store in ${installedStoreDir}; one process can use one storeDir, received ${dir}`,
    });
  }
  if ((globalThis as { indexedDB?: unknown }).indexedDB !== undefined) {
    throw new ConfigurationError({
      code: "indexeddb_already_installed",
      message:
        "gateway-matrix: globalThis.indexedDB is already set by other code, so the crypto store cannot be placed in opts.encryption.storeDir",
    });
  }
  const setGlobalVars = await load();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  setGlobalVars(globalThis, {
    checkOrigin: false,
    databaseBasePath: dir,
    deleteDatabaseFiles: false,
  });
  installedStoreDir = dir;
}
