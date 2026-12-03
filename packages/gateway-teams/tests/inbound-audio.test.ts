/**
 * An inbound Teams audio file as `event.audio` (row H-2).
 *
 * The attachment is the documented "Message activity with file attachment example" ("Send and
 * receive files from a bot", https://learn.microsoft.com/microsoftteams/platform/resources/bot-v3/bots-files,
 * read 2026-12-03): `contentType` `application/vnd.microsoft.teams.file.download.info`, a
 * `contentUrl`, a `name` and `content` with `downloadUrl`, `uniqueId`, `fileType` and `etag`. The
 * example's file is a `.txt` at `https://download.link`; here it is an `.m4a` and the download URL
 * is on the OneDrive host its `contentUrl` names. The token and `tempauth` rules are those of
 * "Authenticate bot file requests"
 * (https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/bots-filesv4, read
 * 2026-12-03). SharePoint is answered in-process.
 */

import { InboundAudioReadError, type MessageEvent } from "loopzero-gateway";
import { describe, expect, it, vi } from "vitest";

import { TeamsAdapter } from "../src/adapter.js";
import { normalizeTeamsActivity } from "../src/normalize.js";
import type { TeamsFileAccessToken, TeamsFileSource } from "../src/read-audio.js";

const HOST = "contoso-my.sharepoint.com";
const TEMPAUTH_URL = `https://${HOST}/personal/johnadams_contoso_com/_layouts/15/download.aspx?UniqueId=1150D938&tempauth=v1.abc`;
const PLAIN_URL = `https://${HOST}/personal/johnadams_contoso_com/_layouts/15/download.aspx?UniqueId=1150D938`;
const FILE_TOKEN = "file-token-for-sharepoint";
const M4A = new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]);

/** The documented file attachment, carrying an audio file. */
function fileAttachment(content: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contentType: "application/vnd.microsoft.teams.file.download.info",
    contentUrl: `https://${HOST}/personal/johnadams_contoso_com/Documents/Applications/voice-note.m4a`,
    name: "voice-note.m4a",
    content: {
      downloadUrl: TEMPAUTH_URL,
      uniqueId: "1150D938-8870-4044-9F2C-5BBDEBA70C9D",
      fileType: "m4a",
      etag: "123",
      ...content,
    },
  };
}

function personalActivity(attachments: unknown[], text = ""): Record<string, unknown> {
  return {
    type: "message",
    id: "act-audio",
    text,
    conversation: { id: "conv-1", conversationType: "personal", tenantId: "tenant-activity" },
    channelData: { tenant: { id: "tenant-activity" } },
    from: { id: "u1", name: "John Adams" },
    attachments,
  };
}

function sharePoint(answer: () => Response = () => new Response(M4A as Uint8Array<ArrayBuffer>)) {
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    requests.push({ url, authorization: new Headers(init.headers).get("authorization") });
    return answer();
  };
  return { requests, fetch };
}

function audioOf(attachments: unknown[], source: TeamsFileSource) {
  return normalizeTeamsActivity(personalActivity(attachments), undefined, source).audio;
}

describe("an inbound Teams audio file", () => {
  it("carries the audio with the media type of its fileType and requests nothing yet", () => {
    const { fetch, requests } = sharePoint();

    const audio = audioOf([fileAttachment()], { fetch });

    expect(audio).toMatchObject({ mediaType: "audio/mp4", durationSeconds: 0 });
    expect(requests).toEqual([]);
  });

  it("downloads once with the app's file token, asked for the URL host in the file's tenant", async () => {
    const { fetch, requests } = sharePoint();
    const fileAccessToken = vi.fn<TeamsFileAccessToken>(async () => FILE_TOKEN);
    const audio = audioOf([fileAttachment({ tenantId: "tenant-file" })], {
      fetch,
      fileAccessToken,
    });

    expect(await audio?.read()).toEqual(M4A);
    expect(await audio?.read()).toEqual(M4A);

    expect(requests).toEqual([{ url: TEMPAUTH_URL, authorization: `Bearer ${FILE_TOKEN}` }]);
    expect(fileAccessToken.mock.calls[0]?.[0]).toMatchObject({
      host: HOST,
      tenantId: "tenant-file",
    });
  });

  it("asks for the activity's tenant when the attachment names none", async () => {
    const { fetch } = sharePoint();
    const fileAccessToken = vi.fn<TeamsFileAccessToken>(async () => FILE_TOKEN);

    await audioOf([fileAttachment()], { fetch, fileAccessToken })?.read();

    expect(fileAccessToken.mock.calls[0]?.[0]).toMatchObject({ tenantId: "tenant-activity" });
  });

  it("falls back to the tempauth URL with no token when no file token is configured", async () => {
    const { fetch, requests } = sharePoint();

    await audioOf([fileAttachment()], { fetch })?.read();

    expect(requests).toEqual([{ url: TEMPAUTH_URL, authorization: null }]);
  });

  it("refuses a URL without tempauth when the file token request fails, sending nothing", async () => {
    const { fetch, requests } = sharePoint();
    const fileAccessToken: TeamsFileAccessToken = async () => {
      throw new Error("AADSTS7000215: invalid client secret");
    };
    const audio = audioOf([fileAttachment({ downloadUrl: PLAIN_URL })], { fetch, fileAccessToken });

    const error = await audio?.read().catch((err: unknown) => err);

    expect(error).toBeInstanceOf(InboundAudioReadError);
    expect((error as InboundAudioReadError).reason).toBe("file_token_unavailable");
    expect(requests).toEqual([]);
  });

  it("refuses a download URL off SharePoint with untrusted_host, never sending the token", async () => {
    const { fetch, requests } = sharePoint();
    const fileAccessToken = vi.fn<TeamsFileAccessToken>(async () => FILE_TOKEN);
    const audio = audioOf([fileAttachment({ downloadUrl: "https://download.link/?tempauth=x" })], {
      fetch,
      fileAccessToken,
    });

    const error = await audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("untrusted_host");
    expect(requests).toEqual([]);
    expect(fileAccessToken).not.toHaveBeenCalled();
  });

  it("rejects with InboundAudioReadError naming the status, never the token, when SharePoint refuses", async () => {
    const { fetch } = sharePoint(() => new Response("", { status: 401 }));
    const audio = audioOf([fileAttachment()], { fetch, fileAccessToken: async () => FILE_TOKEN });

    const error = await audio?.read().catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("download_status_401");
    expect((error as Error).message).not.toContain(FILE_TOKEN);
  });

  it("rejects audio whose body passes 20 MiB with too_large", async () => {
    const big = new Uint8Array(20 * 1024 * 1024 + 1);
    const { fetch } = sharePoint(() => new Response(big as Uint8Array<ArrayBuffer>));

    const error = await audioOf([fileAttachment()], { fetch })
      ?.read()
      .catch((err: unknown) => err);

    expect((error as InboundAudioReadError).reason).toBe("too_large");
  });

  it("leaves a message with a non-audio file unchanged, with no audio", () => {
    const { fetch } = sharePoint();
    const activity = personalActivity(
      [fileAttachment({ fileType: "txt", downloadUrl: TEMPAUTH_URL })],
      "here is the report",
    );

    const event = normalizeTeamsActivity(activity, undefined, { fetch });

    expect(event.text).toBe("here is the report");
    expect(event.audio).toBeUndefined();
  });
});

describe("TeamsAdapter with an audio file", () => {
  it("delivers event.audio read with the configured file token", async () => {
    const { fetch, requests } = sharePoint();
    const handlers: Record<string, (event: unknown) => Promise<void> | void> = {};
    const fakeApp = {
      initialize: async () => undefined,
      start: async () => undefined,
      stop: async () => undefined,
      send: async () => ({ id: "sent-1" }),
      on: (name: string, cb: (event: unknown) => Promise<void> | void) => {
        handlers[name] = cb;
      },
    };
    const adapter = new TeamsAdapter({
      clientId: "client-1",
      clientSecret: "secret-1",
      tenantId: "tenant-1",
      fileAccessToken: async () => FILE_TOKEN,
      __fetch: fetch,
      __appFactory: () => fakeApp as never,
      __tokenFetcher: async () => ({ ok: true, status: 200 }),
    });
    await adapter.connect();
    const received: MessageEvent[] = [];
    adapter.onInbound(async (event) => {
      received.push(event);
    });

    await handlers.activity?.({ activity: personalActivity([fileAttachment()]) });

    expect(received).toHaveLength(1);
    expect(await received[0]?.audio?.read()).toEqual(M4A);
    expect(requests[0]?.authorization).toBe(`Bearer ${FILE_TOKEN}`);
  });
});
