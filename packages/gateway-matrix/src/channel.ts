/**
 * `matrixChannel` — the Matrix channel described as data.
 *
 * Typed locally on purpose: the object is structurally a `ChannelDescriptor`, and the integration
 * package's typecheck is where a drift between the two fails.
 */

import { channelConfigReaders } from "loopzero-gateway";
import { type ConfigField, field } from "../../../shared/channel-config-field.js";
import { envValueReaders } from "../../../shared/env-value-readers.js";
import { MatrixAdapter } from "./adapter.js";
import type { MatrixEncryptionOptions } from "./encryption.js";
import { ConfigurationError } from "./errors.js";
import type { MatrixAdapterOptions } from "./types.js";

const readers = channelConfigReaders(
  "gateway-matrix",
  (options) => new ConfigurationError(options),
);
const { invalid } = readers;

/** Only `undefined` is absent: `null` and `""` are wrong shapes and throw `invalid_config`. */
const isAbsent = (value: unknown): boolean => value === undefined;

/** Readers for values that may arrive as env strings; only `undefined` is absent. */
const read = {
  ...envValueReaders(invalid),
  string: readers.requiredString,
};

function readAcceptInvite(
  config: Readonly<Record<string, unknown>>,
): MatrixAdapterOptions["acceptInvite"] {
  const value = config.acceptInvite;
  if (isAbsent(value)) return undefined;
  if (typeof value !== "function") throw invalid("acceptInvite", "a function");
  return value as MatrixAdapterOptions["acceptInvite"];
}

/** A supplied string that is not empty; only `undefined` is absent. */
function readOptionalString(
  config: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = config[key];
  if (isAbsent(value)) return undefined;
  if (typeof value !== "string" || value === "") throw invalid(key, "a non-empty string");
  return value;
}

/** The env form of encryption: a store directory, and optionally the password its key comes from. */
function encryptionFromEnvFields(
  storeDir: string | undefined,
  storagePassword: string | undefined,
): MatrixEncryptionOptions | undefined {
  if (storeDir !== undefined) {
    return { storeDir, ...(storagePassword === undefined ? {} : { storagePassword }) };
  }
  if (storagePassword !== undefined) {
    throw invalid(
      "encryptionStoreDir",
      "set (MATRIX_ENCRYPTION_STORE_DIR) when encryptionPassword is set",
    );
  }
  return undefined;
}

/**
 * End-to-end encryption, from the two env fields or from a programmatic `encryption` object (the
 * only way to give a 32-byte `storageKey`), never both. The adapter validates the result.
 */
function readEncryption(
  config: Readonly<Record<string, unknown>>,
): MatrixEncryptionOptions | undefined {
  const storeDir = readOptionalString(config, "encryptionStoreDir");
  const storagePassword = readOptionalString(config, "encryptionPassword");
  const value = config.encryption;
  if (isAbsent(value)) return encryptionFromEnvFields(storeDir, storagePassword);
  if (typeof value !== "object" || value === null)
    throw invalid("encryption", "an object with storeDir");
  if (storeDir !== undefined || storagePassword !== undefined) {
    throw invalid(
      "encryption",
      "given alone, without encryptionStoreDir or encryptionPassword (MATRIX_ENCRYPTION_STORE_DIR, MATRIX_ENCRYPTION_PASSWORD)",
    );
  }
  return value as MatrixEncryptionOptions;
}

const CONFIG: ReadonlyArray<ConfigField> = [
  field(
    "homeserverUrl",
    "MATRIX_HOMESERVER_URL",
    "Base URL of the Matrix homeserver, e.g. https://matrix.example.org.",
  ),
  field("accessToken", "MATRIX_ACCESS_TOKEN", "Access token of the bot account.", { secret: true }),
  field("userId", "MATRIX_USER_ID", "Matrix user id of the bot, e.g. @bot:example.org."),
  field(
    "freshnessWindowMs",
    "MATRIX_FRESHNESS_WINDOW_MS",
    "Events older than this many milliseconds are dropped.",
    { required: false },
  ),
  field(
    "requireMention",
    "MATRIX_REQUIRE_MENTION",
    "When true, group messages reach the handler only if they mention the bot.",
    { required: false },
  ),
  field(
    "maxFileBytes",
    "MATRIX_MAX_FILE_BYTES",
    "Largest file or image in bytes the adapter uploads or reads; default 52428800 (50 MiB).",
    { required: false },
  ),
  field(
    "encryptionStoreDir",
    "MATRIX_ENCRYPTION_STORE_DIR",
    "Turns on end-to-end encryption: the directory that keeps the crypto store across restarts. Needs the optional peer indexeddbshim.",
    { required: false },
  ),
  field(
    "encryptionPassword",
    "MATRIX_ENCRYPTION_PASSWORD",
    "Password the crypto store's key is derived from; needs MATRIX_ENCRYPTION_STORE_DIR.",
    { required: false, secret: true },
  ),
  {
    key: "encryption",
    required: false,
    secret: false,
    description:
      "Programmatic MatrixEncryptionOptions, for a 32-byte storageKey; not together with the two encryption variables. No env binding.",
  },
  {
    key: "acceptInvite",
    required: false,
    secret: false,
    description: "Programmatic callback deciding whether to accept a room invite; no env binding.",
  },
];

/**
 * The Matrix channel: a sync loop the adapter opens itself, so it needs no webhook route.
 *
 * `create` validates each value with this package's `ConfigurationError` and makes no network call.
 *
 * @public
 */
export const matrixChannel = {
  platform: "matrix" as const,
  transport: "socket" as const,
  senderIdentity: "authenticated" as const,
  config: CONFIG,
  create(config: Readonly<Record<string, unknown>>): MatrixAdapter {
    const homeserverUrl = read.string(config, "homeserverUrl");
    const accessToken = read.string(config, "accessToken");
    const userId = read.string(config, "userId");
    const freshnessWindowMs = read.number(config, "freshnessWindowMs");
    const requireMention = read.boolean(config, "requireMention");
    const maxFileBytes = read.number(config, "maxFileBytes");
    const acceptInvite = readAcceptInvite(config);
    const encryption = readEncryption(config);
    return new MatrixAdapter({
      homeserverUrl,
      accessToken,
      userId,
      ...(freshnessWindowMs === undefined ? {} : { freshnessWindowMs }),
      ...(requireMention === undefined ? {} : { requireMention }),
      ...(maxFileBytes === undefined ? {} : { maxFileBytes }),
      ...(acceptInvite === undefined ? {} : { acceptInvite }),
      ...(encryption === undefined ? {} : { encryption }),
    });
  },
};
