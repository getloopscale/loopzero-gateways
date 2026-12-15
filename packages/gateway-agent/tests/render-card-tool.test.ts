import type { CardSpec, SendResult } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import { renderCardTool } from "../src/index.js";

function toolWith(result: SendResult) {
  const sent: CardSpec[] = [];
  const tool = renderCardTool({
    reply: async (_text, { card }) => {
      sent.push(card);
      return result;
    },
  });
  const call = async (input: Record<string, unknown>) =>
    JSON.parse((await tool.handler(input)) as string) as unknown;
  return { sent, call };
}

const card = { title: "Sales", sections: [{ kind: "metric", label: "Orders", value: "42" }] };

describe("renderCardTool", () => {
  it("sends the card the model wrote", async () => {
    const { sent, call } = toolWith({ ok: true, messageId: "1" });

    expect(await call(card)).toEqual({ sent: true });
    expect(sent).toEqual([card]);
  });

  it("gives the model every problem of a malformed card and sends nothing", async () => {
    const { sent, call } = toolWith({ ok: true });

    const answer = await call({
      sections: [
        { kind: "table", columns: ["a", "b"], rows: [["1"]] },
        { kind: "chart" },
        { kind: "link", label: "Open", url: "javascript:alert(1)" },
      ],
    });

    expect(answer).toEqual({
      sent: false,
      problems: [
        "section 1: row 1 must have 2 text cells, one per column",
        "section 2: kind must be one of text, fields, metric, table, image, link",
        "section 3: url must be an http or https address",
      ],
    });
    expect(sent).toEqual([]);
  });

  it("gives the model the limits of the platform the card passes", async () => {
    const problems = ["the title length is 151, over Slack's limit of 150"];
    const { call } = toolWith({
      ok: false,
      error: { code: "invalid_card", message: problems.join("; "), problems },
    });

    expect(await call(card)).toEqual({ sent: false, problems });
  });

  it("tells the model to answer in text where the chat shows no cards", async () => {
    const { call } = toolWith({
      ok: false,
      error: { code: "cards_unsupported", message: "irc adapter cannot send cards" },
    });

    expect(await call(card)).toEqual({
      sent: false,
      reason: "This chat does not show cards. Answer in text instead.",
    });
  });
});
