/**
 * What a payload mapping is handed besides the body.
 *
 * @public
 */
export interface PayloadMappingRequest {
  readonly headers: Headers;
}

/**
 * Turns a verified delivery into the text the agent is given. Returning `undefined` skips the
 * delivery: no run starts. A throw refuses the delivery.
 *
 * @public
 */
export type PayloadMapping = (body: string, request: PayloadMappingRequest) => string | undefined;

/**
 * A template could not be read, or a delivery did not fit it.
 *
 * @public
 */
export class PayloadTemplateError extends Error {
  override readonly name = "PayloadTemplateError";
}

const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const PATH = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/;

/** The value at `path`, read through own properties only, so `constructor` or `length` name nothing. */
function valueAt(root: unknown, path: readonly string[]): unknown {
  let current = root;
  for (const key of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function asText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * A payload mapping from a template: each `{{path.to.field}}` is replaced by that field of the
 * JSON body, with `.` stepping into an object key or an array index. A number or boolean is
 * written as text, an object or array as JSON, and a missing field or `null` as nothing. Throws
 * `PayloadTemplateError` at once for a template with no placeholder or a malformed one, and on a
 * delivery whose body is not a JSON object or array.
 *
 * The rendered text is still the sender's data: `createTrigger` frames it as untrusted.
 *
 * @public
 */
export function payloadTemplate(template: string): PayloadMapping {
  const placeholders = [...template.matchAll(PLACEHOLDER)];
  if (placeholders.length === 0) {
    throw new PayloadTemplateError("the payload template has no {{path}} placeholder");
  }
  for (const [whole, inner] of placeholders) {
    if (!PATH.test((inner ?? "").trim())) {
      throw new PayloadTemplateError(
        `the payload template placeholder ${whole} is not a field path`,
      );
    }
  }
  return (body) => {
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new PayloadTemplateError("the delivery body is not JSON");
    }
    if (typeof payload !== "object" || payload === null) {
      throw new PayloadTemplateError("the delivery body is not a JSON object or array");
    }
    return template.replace(PLACEHOLDER, (_whole, inner: string) =>
      asText(valueAt(payload, inner.trim().split("."))),
    );
  };
}
