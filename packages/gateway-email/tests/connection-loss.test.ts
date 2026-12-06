/**
 * A lost IMAP connection: the adapter opens a new one, keeps its cursor, and dispatches the mail
 * that arrived meanwhile. Each IMAP client the adapter builds is a fresh fake, as a real reconnect
 * builds a fresh `ImapFlow`.
 */

import type { MessageEvent } from "loopzero-gateway";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmailAdapter } from "../src/adapter.js";
import type { FetchedMessage, IImapClient, MailboxStatus } from "../src/imap-client.js";
import type { ISmtpClient, SmtpSendOptions } from "../src/smtp-client.js";

/** The server side the fakes share: the mail survives a dropped connection, as on a real server. */
class FakeMailbox {
  readonly messages: FetchedMessage[] = [];
  readonly seen = new Set<number>();
  uidValidity = 7;
  /** Connection attempts that fail before one succeeds (a server still unreachable). */
  refuseConnects = 0;

  deliver(uid: number, from: string, body: string): void {
    const source = Buffer.from(
      [
        `From: ${from}`,
        "To: bot@example.com",
        "Subject: Test",
        `Message-ID: <m${uid}@example.com>`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        body,
      ].join("\r\n"),
    );
    this.messages.push({ uid, source, headers: new Map() });
  }

  uidNext(): number {
    return Math.max(0, ...this.messages.map((message) => message.uid)) + 1;
  }
}

class FakeImap implements IImapClient {
  private lost: ((cause: Error | undefined) => void) | undefined;
  open = false;
  onExists: (() => void) | undefined;

  constructor(private readonly mailbox: FakeMailbox) {}

  onConnectionLost(listener: (cause: Error | undefined) => void): void {
    this.lost = listener;
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async connect(): Promise<void> {
    if (this.mailbox.refuseConnects > 0) {
      this.mailbox.refuseConnects -= 1;
      throw new Error("connect ECONNREFUSED 127.0.0.1:993");
    }
    this.open = true;
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async disconnect(): Promise<void> {
    this.open = false;
  }
  supportsIdle(): boolean {
    return true;
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async mailboxStatus(): Promise<MailboxStatus> {
    return { uidValidity: this.mailbox.uidValidity, uidNext: this.mailbox.uidNext() };
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async fetchUnseen(sinceUid?: number): Promise<FetchedMessage[]> {
    if (!this.open) throw new Error("Connection not available");
    return this.mailbox.messages.filter(
      (m) => !this.mailbox.seen.has(m.uid) && m.uid >= (sinceUid ?? 0),
    );
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async markSeen(uids: readonly number[]): Promise<void> {
    if (!this.open) throw new Error("Connection not available");
    for (const uid of uids) this.mailbox.seen.add(uid);
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async startIdle(onExists: () => void): Promise<void> {
    this.onExists = onExists;
  }
  async stopIdle(): Promise<void> {
    this.onExists = undefined;
  }
  /** The transport dropped: the server is still there, this connection is not. */
  drop(cause?: Error): void {
    this.open = false;
    this.lost?.(cause);
  }
}

class FakeSmtp implements ISmtpClient {
  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(): Promise<true> {
    return true;
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async send(_options: SmtpSendOptions): Promise<string> {
    return "sent@example.com";
  }
  async close(): Promise<void> {}
}

function build() {
  const mailbox = new FakeMailbox();
  const clients: FakeImap[] = [];
  const adapter = new EmailAdapter({
    address: "bot@example.com",
    password: "secret",
    imapHost: "imap.example.com",
    smtpHost: "smtp.example.com",
    __imapFactory: () => {
      const client = new FakeImap(mailbox);
      clients.push(client);
      return client;
    },
    __smtpFactory: () => new FakeSmtp(),
  });
  const received: MessageEvent[] = [];
  adapter.onInbound(async (event) => {
    received.push(event);
  });
  return { adapter, mailbox, clients, received, current: () => clients[clients.length - 1] };
}

/** Let the fire-and-forget drains and their queued dispatches finish, without moving the clock. */
async function settle(adapter: EmailAdapter): Promise<void> {
  for (let round = 0; round < 10; round += 1) {
    await vi.advanceTimersByTimeAsync(0);
    await adapter._drainDispatchQueue();
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("EmailAdapter — a lost IMAP connection", () => {
  let errored: string[] = [];
  beforeEach(() => {
    // Only the timers the reconnect schedules: mailparser needs real setImmediate to parse.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    errored = [];
    vi.spyOn(console, "error").mockImplementation(
      (...a: unknown[]) => void errored.push(a.map(String).join(" ")),
    );
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens a new connection and dispatches the mail that arrived while it was down", async () => {
    const { adapter, mailbox, clients, received, current } = build();
    expect(await adapter.connect()).toBe(true);
    mailbox.deliver(1, "alice@example.org", "before the drop");
    current()?.onExists?.();
    await settle(adapter);
    expect(received.map((event) => event.text.trim())).toEqual(["before the drop"]);

    current()?.drop(new Error("read ECONNRESET"));
    mailbox.deliver(2, "alice@example.org", "while it was down");
    await vi.advanceTimersByTimeAsync(1_000);
    await settle(adapter);

    expect(clients).toHaveLength(2);
    expect(current()?.open).toBe(true);
    expect(received.map((event) => event.text.trim())).toEqual([
      "before the drop",
      "while it was down",
    ]);
    expect(errored.join("\n")).toContain("IMAP connection lost (read ECONNRESET)");
    await adapter.disconnect();
  });

  it("keeps retrying with growing delays while the server refuses, then resumes", async () => {
    const { adapter, mailbox, clients, received, current } = build();
    await adapter.connect();
    mailbox.refuseConnects = 2;

    current()?.drop();
    mailbox.deliver(1, "alice@example.org", "after the outage");
    await vi.advanceTimersByTimeAsync(1_000); // first retry, refused
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_999); // the second waits 2 s
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // second retry, refused
    expect(clients).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(4_000); // third retry, accepted
    await settle(adapter);

    expect(clients).toHaveLength(4);
    expect(received.map((event) => event.text.trim())).toEqual(["after the outage"]);
    expect(errored.filter((line) => line.includes("IMAP reconnect failed"))).toHaveLength(2);
    await adapter.disconnect();
  });

  it("does not reconnect after disconnect()", async () => {
    const { adapter, clients, current } = build();
    await adapter.connect();
    const client = current();
    await adapter.disconnect();

    client?.drop();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(clients).toHaveLength(1);
  });

  it("stops a pending retry when disconnect() is called during the outage", async () => {
    const { adapter, mailbox, clients, current } = build();
    await adapter.connect();
    mailbox.refuseConnects = 100;
    current()?.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clients).toHaveLength(2);

    await adapter.disconnect();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(clients).toHaveLength(2);
  });

  it("does not dispatch a mail twice when the connection drops after it was handled", async () => {
    const { adapter, mailbox, received, current } = build();
    await adapter.connect();
    mailbox.deliver(1, "alice@example.org", "only once");
    current()?.onExists?.();
    await settle(adapter);

    current()?.drop();
    await vi.advanceTimersByTimeAsync(1_000);
    await settle(adapter);

    expect(received.map((event) => event.text.trim())).toEqual(["only once"]);
    await adapter.disconnect();
  });
});
