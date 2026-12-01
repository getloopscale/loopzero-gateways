/**
 * The Matrix content repository, as the adapter uses it (Client-Server API v1.19, "Content
 * repository", https://spec.matrix.org/v1.19/client-server-api/#content-repository, read
 * 2026-12-01):
 *
 * - upload: `POST /_matrix/media/v3/upload?filename=<name>` with the bytes as the body and their
 *   media type as `Content-Type`; the answer is `{ "content_uri": "mxc://<server>/<id>" }`. A 413
 *   with `M_TOO_LARGE` means the server's own limit is lower than the file.
 * - download: `GET /_matrix/client/v1/media/download/{serverName}/{mediaId}` with the access token
 *   in the `Authorization` header (added in v1.11; the unauthenticated `/_matrix/media/v3/download`
 *   is deprecated and frozen by servers from v1.12, so it is not used). The spec says a client
 *   SHOULD NOT put the token in the query string, and may be redirected (307/308) to a CDN; `fetch`
 *   follows the redirect and drops the `Authorization` header when it leaves the origin.
 *
 * Calls go straight to the homeserver with `fetch` rather than through matrix-js-sdk, so the narrow
 * client interface the adapter takes does not have to grow, and a test can answer them in-process.
 */

/** The `fetch` this module calls; injected in tests so nothing reaches a homeserver. */
export type MediaFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where the content repository is and the token that may use it. */
export interface MediaEndpoint {
  readonly homeserverUrl: string;
  readonly accessToken: string;
  readonly fetch: MediaFetch;
}

/**
 * An upload failed. It carries `httpStatus` and `errcode` the way matrix-js-sdk's `MatrixError`
 * does, so the adapter maps both with one function. `httpStatus` is `undefined` only when the
 * request got no answer at all.
 */
export class MatrixMediaError extends Error {
  override readonly name = "MatrixMediaError";
  constructor(
    message: string,
    readonly httpStatus: number | undefined,
    readonly errcode: string | undefined,
  ) {
    super(message);
  }
}

/** Why an inbound file could not be read. The message never holds the access token. */
export class MediaReadError extends Error {
  override readonly name = "MediaReadError";
  constructor(readonly reason: string) {
    super(`matrix file not read: ${reason}`);
  }
}

const REQUEST_TIMEOUT_MS = 60_000;

function base(endpoint: MediaEndpoint): string {
  return endpoint.homeserverUrl.replace(/\/+$/, "");
}

/**
 * Upload `bytes` and return their `mxc://` URI. Throws a {@link MatrixMediaError} on a refusal.
 * `filename` goes in the query when given; an encrypted upload leaves it out, so the homeserver does
 * not learn the name of a file whose content it cannot read. `label` names the file in errors.
 */
export async function uploadMedia(
  endpoint: MediaEndpoint,
  bytes: Uint8Array,
  contentType: string,
  filename: string | undefined,
  label = filename ?? "attachment",
): Promise<string> {
  const query = filename === undefined ? "" : `?filename=${encodeURIComponent(filename)}`;
  const url = `${base(endpoint)}/_matrix/media/v3/upload${query}`;
  let response: Response;
  try {
    response = await endpoint.fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${endpoint.accessToken}`, "content-type": contentType },
      body: bytes as Uint8Array<ArrayBuffer>,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "unknown";
    throw new MatrixMediaError(
      `upload of "${label}" got no answer (${name})`,
      undefined,
      undefined,
    );
  }
  return contentUriOf(response, label);
}

/** The `content_uri` of an upload answer, or the {@link MatrixMediaError} it amounts to. */
async function contentUriOf(response: Response, label: string): Promise<string> {
  const body = (await response.json().catch(() => undefined)) as
    | { content_uri?: unknown; errcode?: unknown; error?: unknown }
    | undefined;
  if (!response.ok) {
    const errcode = typeof body?.errcode === "string" ? body.errcode : undefined;
    const why = typeof body?.error === "string" ? body.error : "no detail";
    throw new MatrixMediaError(
      `homeserver answered ${response.status} to the upload of "${label}": ${why}`,
      response.status,
      errcode,
    );
  }
  const uri = body?.content_uri;
  if (typeof uri !== "string" || !uri.startsWith("mxc://")) {
    throw new MatrixMediaError(
      `homeserver answered the upload of "${label}" with no content_uri`,
      response.status,
      undefined,
    );
  }
  return uri;
}

const MXC = /^mxc:\/\/([^/?#]+)\/([A-Za-z0-9_-]+)$/;

/**
 * The bytes at `mxc`, at most `maxBytes` of them. Rejects with a {@link MediaReadError} for a URI
 * that is not `mxc://`, a refusal, a timeout, or a body longer than the bound.
 */
export async function downloadMedia(
  endpoint: MediaEndpoint,
  mxc: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const match = MXC.exec(mxc);
  if (match === null) throw new MediaReadError(`"${mxc}" is not an mxc:// URI`);
  const [, serverName, mediaId] = match as unknown as [string, string, string];
  const url = `${base(endpoint)}/_matrix/client/v1/media/download/${encodeURIComponent(serverName)}/${encodeURIComponent(mediaId)}`;
  let response: Response;
  try {
    response = await endpoint.fetch(url, {
      headers: { authorization: `Bearer ${endpoint.accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "unknown";
    throw new MediaReadError(`request for ${mxc} failed (${name})`);
  }
  if (!response.ok) throw new MediaReadError(`homeserver answered ${response.status} for ${mxc}`);
  if (response.body === null) return new Uint8Array();
  return readBounded(response.body, maxBytes, mxc);
}

/** The next chunk of `reader`, or `undefined` at the end; a failed read is a {@link MediaReadError}. */
async function nextChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  mxc: string,
): Promise<Uint8Array | undefined> {
  try {
    const next = await reader.read();
    return next.done ? undefined : next.value;
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : "unknown";
    throw new MediaReadError(`reading ${mxc} failed (${name})`);
  }
}

function joined(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function readBounded(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  mxc: string,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (
    let chunk = await nextChunk(reader, mxc);
    chunk !== undefined;
    chunk = await nextChunk(reader, mxc)
  ) {
    total += chunk.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new MediaReadError(`${mxc} is larger than ${maxBytes} bytes`);
    }
    chunks.push(chunk);
  }
  return joined(chunks, total);
}
