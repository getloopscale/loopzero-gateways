/**
 * The logger handed to Baileys, which writes nothing.
 *
 * Without one, Baileys logs to stdout from level `info` up, and what it logs is personal: the number
 * of the account, and the numbers, names and groups of everyone who writes to it, also when the
 * message is not for the bot. Its `warn` and `error` lines carry the same envelopes, so no level is
 * safe to keep. What a host has to know is reported by the backend, on stderr and in `pairing`.
 */

/** Baileys' `ILogger`, as 7.0.0-rc14 declares it. */
export interface BaileysLogger {
  level: string;
  child(bindings: Record<string, unknown>): BaileysLogger;
  trace(entry: unknown, message?: string): void;
  debug(entry: unknown, message?: string): void;
  info(entry: unknown, message?: string): void;
  warn(entry: unknown, message?: string): void;
  error(entry: unknown, message?: string): void;
}

const nothing = (): void => undefined;

export const QUIET_LOGGER: BaileysLogger = {
  level: "silent",
  child: () => QUIET_LOGGER,
  trace: nothing,
  debug: nothing,
  info: nothing,
  warn: nothing,
  error: nothing,
};
