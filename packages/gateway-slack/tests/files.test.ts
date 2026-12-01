/**
 * Files on Slack: outbound attachments go through the external upload flow
 * (`files.getUploadURLExternal`, a POST to the upload URL, `files.completeUploadExternal`), and an
 * inbound `file_share` message exposes its files on demand.
 *
 * `@slack/bolt` is mocked at module level, as the other suites do; the upload POST and the file
 * download go through the adapter's `fetch` option, so nothing reaches Slack. The response shapes
 * are the ones the method references document (read 2026-12-01).
 */

import type { MessageEvent, OutboundFileAttachment, OutboundMessage } from "loopzero-gateway";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** `files.getUploadURLExternal`'s success response, as documented. */
interface GetUploadURLExternalResponse {
  ok: true;
  upload_url: string;
  file_id: string;
}

/** `files.completeUploadExternal`'s success response, as documented. */
interface CompleteUploadExternalResponse {
  ok: true;
  files: Array<{ id: string; title: string }>;
}

let fileCounter = 0;
const getUploadMock = vi.fn(
  async (_args: { filename: string; length: number }): Promise<GetUploadURLExternalResponse> => {
    fileCounter += 1;
    return {
      ok: true,
      upload_url: `https://files.slack.com/upload/v1/F${fileCounter}`,
      file_id: `F${fileCounter}`,
    };
  },
);
const completeMock = vi.fn(
  async (args: {
    files: Array<{ id: string; title: string }>;
  }): Promise<CompleteUploadExternalResponse> => ({ ok: true, files: args.files }),
);
const postMessageMock = vi.fn(async (_args: Record<string, unknown>) => ({ ts: "111.222" }));
const eventMock = vi.fn();

vi.mock("@slack/bolt", () => {
  class MockApp {
    public client = {
      auth: { test: async () => ({ user_id: "UBOT1234" }) },
      chat: { postMessage: postMessageMock },
      files: { getUploadURLExternal: getUploadMock, completeUploadExternal: completeMock },
    };
    event = eventMock;
    start = async () => undefined;
    stop = async () => undefined;
  }
  return { default: { App: MockApp }, App: MockApp };
});

import { SlackAdapter } from "../src/adapter.js";
import { SLACK_MAX_TEXT } from "../src/split.js";

const pdf = new TextEncoder().encode("%PDF-1.7 transcript");
const CHANNEL = { id: "C123", type: "group" } as const;

function file(data: OutboundFileAttachment["data"] = pdf): OutboundFileAttachment {
  return { kind: "file", filename: "transcript.pdf", mediaType: "application/pdf", data };
}

function out(extra: Partial<OutboundMessage>): OutboundMessage {
  return { channel: CHANNEL, text: "", ...extra };
}

interface UploadCall {
  url: string;
  bytes: number[];
}

function harness(uploadStatus = 200) {
  const uploads: UploadCall[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      uploads.push({ url, bytes: [...(init.body as Uint8Array)] });
      return new Response(null, { status: uploadStatus });
    }
    return new Response(pdf, { status: 200 });
  });
  const adapter = new SlackAdapter({
    botToken: "xoxb-secret",
    appToken: "xapp-x",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { adapter, uploads, fetchMock };
}

beforeEach(() => {
  fileCounter = 0;
  getUploadMock.mockClear();
  completeMock.mockClear();
  postMessageMock.mockClear();
  eventMock.mockClear();
});

describe("SlackAdapter.sendMessage with attachments", () => {
  it("uploads a file through the external flow and shares it with the text as initial_comment", async () => {
    const { adapter, uploads } = harness();
    await adapter.connect();

    const result = await adapter.sendMessage(
      out({ text: "your transcript", attachments: [file()] }),
    );

    expect(result).toEqual({ ok: true });
    expect(getUploadMock).toHaveBeenCalledWith({ filename: "transcript.pdf", length: pdf.length });
    expect(uploads).toEqual([{ url: "https://files.slack.com/upload/v1/F1", bytes: [...pdf] }]);
    expect(completeMock).toHaveBeenCalledWith({
      files: [{ id: "F1", title: "transcript.pdf" }],
      channel_id: "C123",
      initial_comment: "your transcript",
    });
    expect(postMessageMock).not.toHaveBeenCalled();
  });

  it("shares into the thread when the channel has a topic", async () => {
    const { adapter } = harness();
    await adapter.connect();

    await adapter.sendMessage(
      out({ channel: { id: "C123", type: "thread", topicId: "100.200" }, attachments: [file()] }),
    );

    expect(completeMock.mock.calls[0]?.[0]).toEqual({
      files: [{ id: "F1", title: "transcript.pdf" }],
      channel_id: "C123",
      thread_ts: "100.200",
    });
  });

  it("names an unnamed image by kind and position and shares all files in one completion", async () => {
    const { adapter } = harness();
    await adapter.connect();

    await adapter.sendMessage(
      out({
        attachments: [{ kind: "image", mediaType: "image/png", data: new Uint8Array([1]) }, file()],
      }),
    );

    expect(getUploadMock.mock.calls.map(([args]) => args.filename)).toEqual([
      "image-1.png",
      "transcript.pdf",
    ]);
    expect(completeMock).toHaveBeenCalledTimes(1);
    expect(completeMock.mock.calls[0]?.[0].files.map((f) => f.id)).toEqual(["F1", "F2"]);
  });

  it("posts a text longer than one message first and answers its ts", async () => {
    const { adapter } = harness();
    await adapter.connect();

    const result = await adapter.sendMessage(
      out({ text: "a".repeat(SLACK_MAX_TEXT + 10), attachments: [file()] }),
    );

    expect(result).toEqual({ ok: true, messageId: "111.222" });
    expect(postMessageMock).toHaveBeenCalledTimes(2);
    expect(completeMock.mock.calls[0]?.[0]).not.toHaveProperty("initial_comment");
  });

  it("shares nothing when the upload POST is not answered 200", async () => {
    const { adapter } = harness(500);
    await adapter.connect();

    const result = await adapter.sendMessage(out({ attachments: [file()] }));

    expect(result.error).toEqual({
      code: "platform_error",
      message: 'Slack answered 500 to the upload of "transcript.pdf"',
    });
    expect(completeMock).not.toHaveBeenCalled();
  });

  it("maps file_upload_size_restricted to attachment_too_large", async () => {
    const { adapter } = harness();
    await adapter.connect();
    getUploadMock.mockRejectedValueOnce(
      Object.assign(new Error("An API error occurred"), {
        code: "slack_webapi_platform_error",
        data: { ok: false, error: "file_upload_size_restricted" },
      }),
    );

    const result = await adapter.sendMessage(out({ attachments: [file()] }));

    expect(result.error?.code).toBe("attachment_too_large");
    expect(completeMock).not.toHaveBeenCalled();
  });

  it("refuses a file over 1 GB as attachment_too_large with no request", async () => {
    const { adapter, uploads } = harness();
    await adapter.connect();
    const big = { size: 1_000_000_001, stream: () => new ReadableStream<Uint8Array>() };

    const result = await adapter.sendMessage(out({ attachments: [file(big)] }));

    expect(result.error?.code).toBe("attachment_too_large");
    expect(getUploadMock).not.toHaveBeenCalled();
    expect(uploads).toEqual([]);
  });

  it("refuses attachments before connect() with not_connected", async () => {
    const { adapter } = harness();

    const result = await adapter.sendMessage(out({ attachments: [file()] }));

    expect(result.error?.code).toBe("not_connected");
    expect(getUploadMock).not.toHaveBeenCalled();
  });

  it("reports image, audio and file attachments with the 1 GB file limit", () => {
    const { adapter } = harness();

    expect(adapter.capabilities.attachments).toEqual(["image", "audio", "file"]);
    expect(adapter.capabilities.files).toEqual({ maxBytes: 1_000_000_000 });
  });
});

describe("SlackAdapter inbound files", () => {
  async function deliver(body: unknown) {
    const { adapter, fetchMock } = harness();
    const events: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      events.push(event);
    });
    await adapter.connect();
    const listener = eventMock.mock.calls.find(([name]) => name === "message")?.[1] as (args: {
      body: unknown;
    }) => Promise<void>;
    await listener({ body });
    return { events, fetchMock };
  }

  const fileShare = (files: unknown[]) => ({
    team_id: "T1",
    event: {
      type: "message",
      subtype: "file_share",
      channel: "D1",
      channel_type: "im",
      user: "U1",
      text: "summarise this",
      ts: "1700000000.000100",
      files,
    },
  });

  it("delivers a file_share message with its document as files, read with the bot token", async () => {
    const { events, fetchMock } = await deliver(
      fileShare([
        {
          id: "F9",
          name: "report.pdf",
          mimetype: "application/pdf",
          size: pdf.length,
          url_private_download: "https://files.slack.com/files-pri/T1-F9/download/report.pdf",
        },
      ]),
    );

    const [document] = events[0]?.files ?? [];
    expect(events[0]?.text).toBe("summarise this");
    expect(document?.filename).toBe("report.pdf");
    expect(document?.mediaType).toBe("application/pdf");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await document?.read()).toEqual(pdf);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://files.slack.com/files-pri/T1-F9/download/report.pdf",
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.headers).toEqual({
      authorization: "Bearer xoxb-secret",
    });
  });

  it("puts an image among images, not files", async () => {
    const { events } = await deliver(
      fileShare([
        {
          id: "F1",
          name: "a.png",
          mimetype: "image/png",
          url_private: "https://files.slack.com/files-pri/T1-F1/a.png",
        },
      ]),
    );

    expect(events[0]?.images).toHaveLength(1);
    expect(events[0]?.files).toBeUndefined();
  });

  it("never sends the token to a host other than files.slack.com", async () => {
    const { events, fetchMock } = await deliver(
      fileShare([{ id: "F2", name: "x.csv", url_private: "https://example.com/x.csv" }]),
    );

    await expect(events[0]?.files?.[0]?.read()).rejects.toThrow(
      "file not read: F2 is not hosted on files.slack.com",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves out a Slack Connect file that arrives without a URL", async () => {
    const { events } = await deliver(fileShare([{ id: "F3", file_access: "check_file_info" }]));

    expect(events[0]?.files).toBeUndefined();
  });
});
