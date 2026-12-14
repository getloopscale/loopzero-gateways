/**
 * Remembers which inbound deliveries were already handled, so a webhook or wake retried by its
 * sender runs once. The default lives in memory and forgets everything on restart; give a durable
 * implementation (a database table keyed by the delivery id) to keep the guarantee across restarts
 * and across processes that share it.
 *
 * @public
 */
export interface DeliveryLedger {
  /**
   * Claims `key` for `ttlMs`. Resolves `true` the first time the key is claimed inside that window,
   * and `false` while an earlier claim is still live. Two concurrent claims of the same key must
   * not both resolve `true`.
   */
  claim(key: string, ttlMs: number): Promise<boolean>;
  /** Forgets `key`, so the next delivery with it is handled. */
  release(key: string): Promise<void>;
}

/** @public */
export interface MemoryDeliveryLedgerOptions {
  /** Most keys kept at once; the oldest claim is dropped first. Default 10000. */
  readonly maxEntries?: number;
  /** Clock in milliseconds. Default `Date.now`. */
  readonly now?: () => number;
}

const DEFAULT_MAX_ENTRIES = 10_000;

/**
 * A {@link DeliveryLedger} held in this process. A restart forgets every claim.
 *
 * @public
 */
export function createMemoryDeliveryLedger(
  options: MemoryDeliveryLedgerOptions = {},
): DeliveryLedger {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError(
      `createMemoryDeliveryLedger: maxEntries must be a positive integer, got ${maxEntries}`,
    );
  }
  const now = options.now ?? Date.now;
  // Insertion order is claim order, so the first entry is always the oldest live claim.
  const expiries = new Map<string, number>();

  const dropExpired = (at: number): void => {
    for (const [key, expiresAt] of expiries) {
      if (expiresAt > at) return;
      expiries.delete(key);
    }
  };

  return {
    async claim(key: string, ttlMs: number): Promise<boolean> {
      if (!(ttlMs > 0)) {
        throw new RangeError(`DeliveryLedger.claim: ttlMs must be positive, got ${ttlMs}`);
      }
      const at = now();
      dropExpired(at);
      const expiresAt = expiries.get(key);
      if (expiresAt !== undefined && expiresAt > at) return false;
      expiries.delete(key);
      expiries.set(key, at + ttlMs);
      if (expiries.size > maxEntries) {
        const oldest = expiries.keys().next().value;
        if (oldest !== undefined) expiries.delete(oldest);
      }
      return true;
    },
    async release(key: string): Promise<void> {
      expiries.delete(key);
    },
  };
}
