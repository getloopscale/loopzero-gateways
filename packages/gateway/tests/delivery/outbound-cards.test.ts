/** A card on an outbound message: the refusals the core answers before `sendMessage` (issue #18). */

import { describe, expect, it } from "vitest";

import type { CardCapability, CardSpec } from "../../src/adapter/card.js";
import { cardSpecProblems } from "../../src/delivery/cards.js";
import { DeliveryRouter } from "../../src/delivery/router.js";
import { cardPlainText, cardTableText } from "../../src/text/card-text.js";
import { MockAdapter } from "../adapter/mock-adapter.js";

/** A mock that shows cards of one section. */
class CardMockAdapter extends MockAdapter {
  override readonly cardSupport: CardCapability = {
    problems: (card) => (card.sections.length > 1 ? ["too many sections"] : []),
  };
}

const card: CardSpec = { title: "Hi", sections: [{ kind: "text", text: "there" }] };

function send(adapter: MockAdapter, more: Record<string, unknown>) {
  const router = new DeliveryRouter();
  router.register(adapter);
  return router.send({
    platform: "telegram",
    channel: { id: "1", type: "dm" },
    text: "",
    ...more,
  });
}

describe("DeliveryRouter.send with a card", () => {
  it("refuses it with cards_unsupported when the adapter shows none", async () => {
    const adapter = new MockAdapter("telegram");
    const result = await send(adapter, { card });
    expect(result.error).toEqual({
      code: "cards_unsupported",
      message: "telegram adapter cannot send cards",
    });
    expect(adapter.sendAttempts).toBe(0);
  });

  it("hands it to an adapter that shows cards, unchanged", async () => {
    const adapter = new CardMockAdapter("telegram");
    expect((await send(adapter, { card, text: "Look" })).ok).toBe(true);
    expect(adapter.sent[0]?.card).toBe(card);
  });

  it.each([
    ["malformed", { card: { sections: [] } }, ["sections must list at least one section"]],
    [
      "over the platform's limits",
      { card: { sections: [...card.sections, ...card.sections] } },
      ["too many sections"],
    ],
    [
      "sent with attachments",
      { card, attachments: [{ kind: "image", data: new Uint8Array([1]), mediaType: "image/png" }] },
      ["a card cannot go with attachments"],
    ],
  ])("refuses one %s with invalid_card and its problems", async (_name, request, problems) => {
    class WithImages extends CardMockAdapter {
      override readonly supportsAttachments = true;
    }
    const adapter = new WithImages("telegram");
    const result = await send(adapter, request);
    expect(result.error).toMatchObject({ code: "invalid_card", problems });
    expect(adapter.sendAttempts).toBe(0);
  });
});

describe("cardSpecProblems", () => {
  it.each([
    [null, "the card must be an object with a list of sections"],
    [{ title: " ", sections: card.sections }, "the title must be text"],
    [{ sections: [{ kind: "toString" }] }, "section 1: kind must be one of"],
    [{ sections: [{ kind: "fields", fields: [{ label: "a" }] }] }, "field 1: value must be text"],
    [{ sections: [{ kind: "table", columns: [], rows: [] }] }, "columns must list at least one"],
    [{ sections: [{ kind: "image", url: "/a.png", alt: "a" }] }, "url must be an http or https"],
  ])("names what is wrong with %j", (value, problem) => {
    expect(cardSpecProblems(value).join("; ")).toContain(problem);
  });
});

describe("a card as text", () => {
  it("cardPlainText keeps every value of the card", () => {
    const text = cardPlainText({
      title: "Sales",
      sections: [
        { kind: "metric", label: "Orders", value: "42", change: "+12%" },
        { kind: "table", columns: ["Region", "Total"], rows: [["North", "10"]] },
        { kind: "link", label: "Open", url: "https://shop.example" },
      ],
    });
    expect(text).toBe(
      "Sales\n\nOrders: 42 (+12%)\n\nRegion: North, Total: 10\n\nOpen: https://shop.example",
    );
  });

  it("cardTableText keeps a cell with a line break on one row", () => {
    expect(cardTableText(["a", "b"], [["x\ny", "1"]])).toBe("a    b\n---  -\nx y  1");
  });
});
