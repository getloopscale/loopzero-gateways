/**
 * A Talk message's placeholders reach the handler rendered, never as raw `{file}` or
 * `{mention-call1}`.
 *
 * Talk's bot webhook sends `object.content` as "A JSON encoded dictionary with a `message` and
 * `parameters` key", whose placeholders the chat view renders from the parameters (Nextcloud Talk
 * bots, https://nextcloud-talk.readthedocs.io/en/latest/bots/, read 2026-12-03). The mention
 * fixture is that page's example content. The file fixture is a voice message, which Talk's chat
 * API sends as the message `{file}` with a `file` rich object (Talk chat API,
 * https://nextcloud-talk.readthedocs.io/en/latest/chat/, read 2026-12-03); its fields are the
 * `file` definition of Nextcloud's rich object strings, where `id`, `name` and `path` are
 * required (https://github.com/nextcloud/server/blob/master/lib/public/RichObjectStrings/Definitions.php,
 * read 2026-12-03). A bot holds only its shared secret, so it cannot download the file.
 */

import { describe, expect, it } from "vitest";

import { type TalkWebhookBody, talkBodyToMessageEvent } from "../src/normalize.js";

function createWith(content: object): TalkWebhookBody {
  return {
    type: "Create",
    actor: { type: "Person", id: "users/alice", name: "Alice" },
    object: { id: "1567", content: JSON.stringify(content) },
    target: { id: "n3xtc10ud" },
  };
}

function textOf(body: TalkWebhookBody): string | undefined {
  const outcome = talkBodyToMessageEvent(body, 1_700_000_000_000);
  return outcome.kind === "event" ? outcome.event.text : undefined;
}

/** A voice message: `{file}` and the `file` rich object of an Opus recording. */
const VOICE_MESSAGE = {
  message: "{file}",
  parameters: {
    file: {
      type: "file",
      id: "42",
      name: "Talk recording from 2026-12-03 10-00-00 (Room).ogg",
      path: "Talk/Talk recording from 2026-12-03 10-00-00 (Room).ogg",
      link: "https://nextcloud.local/index.php/f/42",
      mimetype: "audio/ogg",
      size: "48213",
    },
  },
};

describe("a Talk message with parameters", () => {
  it("names a shared file the bot cannot download instead of the raw {file} placeholder", () => {
    const text = textOf(createWith(VOICE_MESSAGE));

    expect(text).not.toContain("{file}");
    expect(text).toBe(
      '[file "Talk recording from 2026-12-03 10-00-00 (Room).ogg" (audio/ogg), not downloadable by this bot]',
    );
  });

  it("renders a mention placeholder as the parameter's name, as the documented example", () => {
    const content = {
      message: "hi {mention-call1} !",
      parameters: {
        "mention-call1": {
          type: "call",
          id: "n3xtc10ud",
          name: "world",
          "call-type": "group",
          "icon-url": "https://nextcloud.local/ocs/v2.php/apps/spreed/api/v1/room/n3xtc10ud/avatar",
        },
      },
    };

    expect(textOf(createWith(content))).toBe("hi world !");
  });

  it("names a file whose rich object has no mimetype without one", () => {
    const content = {
      message: "{file}",
      parameters: { file: { type: "file", id: "7", name: "notes.txt", path: "notes.txt" } },
    };

    expect(textOf(createWith(content))).toBe('[file "notes.txt", not downloadable by this bot]');
  });

  it("keeps braces that name no parameter", () => {
    const content = { message: "use {curly} braces", parameters: [] };

    expect(textOf(createWith(content))).toBe("use {curly} braces");
  });

  it("leaves a placeholder whose parameter has no name untouched", () => {
    const content = { message: "see {thing}", parameters: { thing: { type: "x", id: "1" } } };

    expect(textOf(createWith(content))).toBe("see {thing}");
  });
});
