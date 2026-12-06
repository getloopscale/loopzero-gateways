/**
 * `ImapClient` over a stand-in `ImapFlow`: what it reports when the connection ends.
 *
 * ImapFlow is an EventEmitter that emits `error` for a failure on an open connection and then
 * `close`. An `error` event with no listener is thrown by Node and ends the process, which a live
 * run against a real IMAP server showed on a reset connection.
 */

import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

const instances: StandInImapFlow[] = [];

class StandInImapFlow extends EventEmitter {
  mailbox: false | { uidValidity: bigint; uidNext: number } = false;
  constructor() {
    super();
    instances.push(this);
  }
  async connect(): Promise<void> {}
  async mailboxOpen(): Promise<void> {
    this.mailbox = { uidValidity: 1n, uidNext: 1 };
  }
  async logout(): Promise<void> {
    this.emit("close");
  }
}

vi.mock("imapflow", () => ({ ImapFlow: StandInImapFlow }));

const { ImapClient } = await import("../src/imap-client.js");

const CONFIG = {
  host: "imap.example.com",
  port: 993,
  secure: true,
  auth: { user: "u", pass: "p" },
};

describe("ImapClient — the end of a connection", () => {
  afterEach(() => {
    instances.length = 0;
  });

  it("reports a dropped connection once, with the error the connection raised", async () => {
    const client = new ImapClient(CONFIG);
    const lost: (Error | undefined)[] = [];
    client.onConnectionLost((cause) => lost.push(cause));
    await client.connect();
    const flow = instances[0];

    const reset = Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    expect(() => flow?.emit("error", reset)).not.toThrow();
    flow?.emit("close");

    expect(lost).toEqual([reset]);
  });

  it("does not report the close its own disconnect() causes", async () => {
    const client = new ImapClient(CONFIG);
    const lost: (Error | undefined)[] = [];
    client.onConnectionLost((cause) => lost.push(cause));
    await client.connect();

    await client.disconnect();

    expect(lost).toEqual([]);
  });
});
