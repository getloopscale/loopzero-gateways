/**
 * E.164 phone normalization (D391, EC-6).
 *
 * Wraps `libphonenumber-js` (full — accepts mobile + toll-free; the
 * `/mobile` sub-bundle was inadequate because it rejects toll-free
 * US 1-800 numbers).
 *
 * @internal
 */

import { parsePhoneNumberFromString } from "libphonenumber-js";

import { ConfigurationError } from "./errors.js";

/**
 * Normalize a free-form phone number to canonical E.164 (`+5511999999999`).
 *
 * Accepts:
 * - International with `+`: `"+5511999999999"` → unchanged.
 * - National without `+` when `defaultCountry` is provided: `("11999999999", "BR")` → `"+5511999999999"`.
 * - Toll-free US (EC-6): `"+18001234567"` → unchanged.
 *
 * Throws `ConfigurationError({ code: "invalid_phone_number" })` on any
 * input that cannot be parsed to a valid number.
 */
export function normalizeE164(input: string, defaultCountry?: string): string {
  if (input.length === 0) {
    throw new ConfigurationError({
      code: "invalid_phone_number",
      message: "gateway-sms: phone number is empty",
      detail: "<empty>",
    });
  }
  const parsed = parsePhoneNumberFromString(
    input,
    defaultCountry as Parameters<typeof parsePhoneNumberFromString>[1],
  );
  if (parsed === undefined || !parsed.isValid()) {
    throw new ConfigurationError({
      code: "invalid_phone_number",
      message: `gateway-sms: invalid phone number ${JSON.stringify(input)}`,
      detail: input,
    });
  }
  return parsed.format("E.164");
}

/**
 * Normalize a number a provider sent in international format, with or without the leading `+`.
 *
 * Plivo and Vonage post `14155550101` for `+14155550101`. Those digits already carry the country
 * code, so `defaultCountry` must not be applied: read as national, they would gain a second country
 * code (`+4914155550101` with `DE`) or be refused (`442079460018` with `US`).
 *
 * Throws the same `ConfigurationError` as {@link normalizeE164} on empty or invalid input.
 */
export function normalizeInternationalE164(input: string): string {
  if (input.length === 0 || input.startsWith("+")) return normalizeE164(input);
  try {
    return normalizeE164(`+${input}`);
  } catch {
    // Report the number as the provider sent it, not with the `+` added here.
    throw new ConfigurationError({
      code: "invalid_phone_number",
      message: `gateway-sms: invalid phone number ${JSON.stringify(input)}`,
      detail: input,
    });
  }
}
