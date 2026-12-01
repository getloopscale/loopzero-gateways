/**
 * Encrypted attachments, as the Matrix Client-Server API specifies them (v1.19, "Sending encrypted
 * attachments", https://spec.matrix.org/v1.19/client-server-api/#sending-encrypted-attachments,
 * read 2026-12-01).
 *
 * A file sent into an encrypted room is encrypted by the client before it is uploaded: a single-use
 * 256-bit AES key, AES-CTR with a 128-bit counter block whose first 64 bits are a random IV and whose
 * last 64 bits start at zero. The homeserver stores only the ciphertext. The key, the counter block
 * and a SHA-256 of the ciphertext travel in the `file` field (an `EncryptedFile`) of the room event,
 * which the room's Megolm session encrypts, so the server never sees them. A receiver MUST check the
 * hash before using the bytes.
 *
 * Everything here is WebCrypto (`globalThis.crypto`), which Node has had since 19.
 */

/** The JSON Web Key of an `EncryptedFile` (spec: "JWK"). */
export interface EncryptedFileKey {
  readonly kty: "oct";
  readonly key_ops: readonly string[];
  readonly alg: "A256CTR";
  /** The key, URL-safe unpadded Base64. */
  readonly k: string;
  readonly ext: true;
}

/** The spec's `EncryptedFile`: where the ciphertext is and what decrypts it. */
export interface EncryptedFile {
  /** The `mxc://` URI of the ciphertext. */
  readonly url: string;
  readonly key: EncryptedFileKey;
  /** The 128-bit counter block, unpadded Base64. */
  readonly iv: string;
  /** Hashes of the ciphertext; `sha256` is unpadded Base64. */
  readonly hashes: { readonly sha256: string };
  /** The protocol version; the spec requires `v2`. */
  readonly v: "v2";
}

/** An `EncryptedFile` before its ciphertext has a URL. */
export type EncryptedFileWithoutUrl = Omit<EncryptedFile, "url">;

/** Why an encrypted attachment could not be decrypted. The message holds no key material. */
export class AttachmentDecryptionError extends Error {
  override readonly name = "AttachmentDecryptionError";
  constructor(readonly reason: string) {
    super(`encrypted attachment not decrypted: ${reason}`);
  }
}

const COUNTER_BITS = 64;

function unpaddedBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/=+$/, "");
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

/** Decodes standard or URL-safe Base64, padded or not (Node's decoder accepts both alphabets). */
function decodeBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
  );
}

/**
 * Encrypt `plaintext` for an encrypted room: a fresh key and IV for every call, so no two files
 * share either. Returns the ciphertext to upload and the `EncryptedFile` fields, less the URL the
 * upload will give.
 */
export async function encryptAttachment(
  plaintext: Uint8Array,
): Promise<{ ciphertext: Uint8Array; file: EncryptedFileWithoutUrl }> {
  const rawKey = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const iv = new Uint8Array(16);
  globalThis.crypto.getRandomValues(iv.subarray(0, 8));
  const key = await globalThis.crypto.subtle.importKey("raw", rawKey, "AES-CTR", false, [
    "encrypt",
  ]);
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: "AES-CTR", counter: iv, length: COUNTER_BITS },
      key,
      plaintext as Uint8Array<ArrayBuffer>,
    ),
  );
  return {
    ciphertext,
    file: {
      key: {
        kty: "oct",
        key_ops: ["encrypt", "decrypt"],
        alg: "A256CTR",
        k: base64Url(rawKey),
        ext: true,
      },
      iv: unpaddedBase64(iv),
      hashes: { sha256: unpaddedBase64(await sha256(ciphertext)) },
      v: "v2",
    },
  };
}

/**
 * Decrypt `ciphertext` with the `EncryptedFile` fields of the event that named it. The SHA-256 of
 * the ciphertext is checked first, as the spec requires; any mismatch or malformed field rejects
 * with an {@link AttachmentDecryptionError} and no plaintext.
 */
export async function decryptAttachment(
  ciphertext: Uint8Array,
  file: EncryptedFileWithoutUrl,
): Promise<Uint8Array> {
  if (file.v !== "v2")
    throw new AttachmentDecryptionError(`unsupported version "${String(file.v)}"`);
  if (file.key?.alg !== "A256CTR" || file.key.kty !== "oct" || typeof file.key.k !== "string") {
    throw new AttachmentDecryptionError("the key is not an A256CTR oct JWK");
  }
  const expected = file.hashes?.sha256;
  if (typeof expected !== "string") throw new AttachmentDecryptionError("no sha256 hash");
  const actual = unpaddedBase64(await sha256(ciphertext));
  if (actual !== expected.replace(/=+$/, "")) {
    throw new AttachmentDecryptionError("the ciphertext does not match its sha256 hash");
  }
  const rawKey = decodeBase64(file.key.k);
  const iv = typeof file.iv === "string" ? decodeBase64(file.iv) : new Uint8Array();
  if (rawKey.length !== 32) throw new AttachmentDecryptionError("the key is not 256 bits");
  if (iv.length !== 16) throw new AttachmentDecryptionError("the iv is not 128 bits");
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    rawKey as Uint8Array<ArrayBuffer>,
    "AES-CTR",
    false,
    ["decrypt"],
  );
  return new Uint8Array(
    await globalThis.crypto.subtle.decrypt(
      { name: "AES-CTR", counter: iv as Uint8Array<ArrayBuffer>, length: COUNTER_BITS },
      key,
      ciphertext as Uint8Array<ArrayBuffer>,
    ),
  );
}
