import { configFromEnv, createChannels, GatewayConfigurationError } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { MatrixAdapter } from "../src/adapter.js";
import { matrixChannel } from "../src/channel.js";
import type { MatrixEncryptionOptions } from "../src/encryption.js";
import type { MatrixAdapterOptions } from "../src/types.js";

const ENV: Record<string, string> = {
  APP_MATRIX_HOMESERVER_URL: "https://matrix.example.org",
  APP_MATRIX_ACCESS_TOKEN: "syt_secret",
  APP_MATRIX_USER_ID: "@bot:example.org",
};

describe("matrixChannel", () => {
  it("builds the adapter from configFromEnv with every required variable set", () => {
    const { config, missing } = configFromEnv(matrixChannel, ENV, "APP_");
    expect(missing).toEqual([]);
    const result = createChannels([{ descriptor: matrixChannel, config, envPrefix: "APP_" }]);
    expect(result.rejected).toEqual([]);
    expect(result.adapters[0]).toBeInstanceOf(MatrixAdapter);
  });

  for (const field of matrixChannel.config.filter((f) => f.required && f.env !== undefined)) {
    it(`reports ${field.env} when it is unset`, () => {
      const env = { ...ENV };
      delete env[`APP_${field.env}`];
      const { config, missing } = configFromEnv(matrixChannel, env, "APP_");
      expect(missing).toEqual([`APP_${field.env}`]);
      const result = createChannels([{ descriptor: matrixChannel, config, envPrefix: "APP_" }]);
      expect(result.adapters).toEqual([]);
      expect(result.rejected[0]?.error).toMatchObject({ code: "missing_required_config" });
      expect(result.rejected[0]?.error.message).toContain(`APP_${field.env}`);
      expect(missing[0]).toBe(`APP_${field.env}`);
    });
  }

  it.each(["homeserverUrl", "accessToken", "userId"])(
    "rejects a number for %s with invalid_config naming the key",
    (key) => {
      const { config } = configFromEnv(matrixChannel, ENV, "APP_");
      expect.assertions(3);
      try {
        matrixChannel.create({ ...config, [key]: 42 });
      } catch (err) {
        expect(err).toBeInstanceOf(GatewayConfigurationError);
        expect((err as GatewayConfigurationError).code).toBe("invalid_config");
        expect((err as Error).message).toContain(key);
      }
    },
  );

  it("rejects a malformed boolean and number", () => {
    const { config } = configFromEnv(matrixChannel, ENV, "APP_");
    expect(() => matrixChannel.create({ ...config, requireMention: "yes" })).toThrow(
      /requireMention/,
    );
    expect(() => matrixChannel.create({ ...config, requireMention: "true" })).not.toThrow();
  });

  it("passes MATRIX_MAX_FILE_BYTES to the adapter's file limit", () => {
    const { config } = configFromEnv(
      matrixChannel,
      { ...ENV, APP_MATRIX_MAX_FILE_BYTES: "1048576" },
      "APP_",
    );
    const adapter = matrixChannel.create(config);
    expect(adapter.capabilities.files).toEqual({ maxBytes: 1_048_576 });
  });

  it("lists exactly the secret fields in configFromEnv(...).secrets", () => {
    const all = { ...ENV };
    for (const f of matrixChannel.config) {
      if (f.env !== undefined) all[`APP_${f.env}`] ??= `value-of-${f.key}`;
    }
    const { secrets } = configFromEnv(matrixChannel, all, "APP_");
    const expected = matrixChannel.config
      .filter((f) => f.secret && f.env !== undefined)
      .map((f) => all[`APP_${f.env}`]);
    expect(secrets).toEqual(expected);
    expect(expected.length).toBeGreaterThan(0);
  });
});

describe("matrixChannel null and overflow", () => {
  it("rejects null and an empty string for a supplied optional value", () => {
    const { config } = configFromEnv(matrixChannel, ENV, "APP_");
    for (const key of ["requireMention", "freshnessWindowMs", "acceptInvite"]) {
      expect(() => matrixChannel.create({ ...config, [key]: null })).toThrow(new RegExp(key));
      expect(() => matrixChannel.create({ ...config, [key]: "" })).toThrow(new RegExp(key));
    }
  });

  it("rejects a digit string that overflows to Infinity", () => {
    const { config } = configFromEnv(matrixChannel, ENV, "APP_");
    expect(() => matrixChannel.create({ ...config, freshnessWindowMs: "9".repeat(400) })).toThrow(
      /freshnessWindowMs/,
    );
  });
});

// getloopscale/loopzero-gateways#5: the descriptor read none of the encryption options, so an app
// built through createChannels could not talk in an end-to-end encrypted room.
describe("matrixChannel encryption", () => {
  /** The options the adapter was built with; the descriptor's whole job is this mapping. */
  const encryptionOf = (adapter: MatrixAdapter): MatrixEncryptionOptions | undefined =>
    (adapter as unknown as { opts: MatrixAdapterOptions }).opts.encryption;

  it("passes MATRIX_ENCRYPTION_STORE_DIR and MATRIX_ENCRYPTION_PASSWORD to the adapter", () => {
    const { config } = configFromEnv(
      matrixChannel,
      {
        ...ENV,
        APP_MATRIX_ENCRYPTION_STORE_DIR: "/var/lib/bot/crypto",
        APP_MATRIX_ENCRYPTION_PASSWORD: "store-password",
      },
      "APP_",
    );
    expect(encryptionOf(matrixChannel.create(config))).toEqual({
      storeDir: "/var/lib/bot/crypto",
      storagePassword: "store-password",
    });
  });

  it("keeps the store password out of the config's plain values", () => {
    const { secrets } = configFromEnv(
      matrixChannel,
      { ...ENV, APP_MATRIX_ENCRYPTION_PASSWORD: "store-password" },
      "APP_",
    );
    expect(secrets).toContain("store-password");
  });

  it("builds no encryption when neither variable is set", () => {
    const { config } = configFromEnv(matrixChannel, ENV, "APP_");
    expect(encryptionOf(matrixChannel.create(config))).toBeUndefined();
  });

  it("passes a programmatic encryption object, storage key included", () => {
    const { config } = configFromEnv(matrixChannel, ENV, "APP_");
    const encryption = { storeDir: "/var/lib/bot/crypto", storageKey: new Uint8Array(32) };
    expect(encryptionOf(matrixChannel.create({ ...config, encryption }))).toEqual(encryption);
  });

  it("lets the adapter refuse an encryption object it cannot use", () => {
    const { config } = configFromEnv(matrixChannel, ENV, "APP_");
    const encryption = { storeDir: "/var/lib/bot/crypto", storageKey: new Uint8Array(16) };
    expect(() => matrixChannel.create({ ...config, encryption })).toThrow(
      expect.objectContaining({ code: "encryption_storage_key_invalid" }),
    );
  });

  it("refuses a store password without a store directory, naming the variable it needs", () => {
    const { config } = configFromEnv(
      matrixChannel,
      { ...ENV, APP_MATRIX_ENCRYPTION_PASSWORD: "store-password" },
      "APP_",
    );
    expect(() => matrixChannel.create(config)).toThrow(/encryptionStoreDir/);
  });

  it("refuses the encryption object together with the encryption variables", () => {
    const { config } = configFromEnv(
      matrixChannel,
      { ...ENV, APP_MATRIX_ENCRYPTION_STORE_DIR: "/var/lib/bot/crypto" },
      "APP_",
    );
    expect(() =>
      matrixChannel.create({ ...config, encryption: { storeDir: "/elsewhere" } }),
    ).toThrow(/encryption/);
  });

  it.each([null, "", 42, "dir"])(
    "refuses an encryption value that is not an object (%s)",
    (value) => {
      const { config } = configFromEnv(matrixChannel, ENV, "APP_");
      expect(() => matrixChannel.create({ ...config, encryption: value })).toThrow(
        expect.objectContaining({ code: "invalid_config" }),
      );
    },
  );
});
