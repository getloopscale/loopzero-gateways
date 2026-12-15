/**
 * `OutboundMessage.card` as an Adaptive Card. Element shapes follow the types of
 * `@microsoft/teams.cards` 2.2.0; the size limit is the one learn.microsoft.com gives for a bot
 * message, read on 2026-12-15.
 *
 * Text goes in `TextRun`s: a `TextBlock` and a `FactSet` parse markdown and Microsoft documents no
 * way to escape it, while a run shows its text as written.
 */

import { type CardCapability, type CardSection, type CardSpec, metricText } from "loopzero-gateway";

/** Microsoft cuts a message off at about 100 KB and says 80 KB is always delivered. */
const MAX_CARD_BYTES = 80 * 1024;
/** Teams moves any action past the sixth into a menu. */
const MAX_LINKS = 6;
const MAX_TABLE_COLUMNS = 20;

interface TextRun {
  readonly type: "TextRun";
  readonly text: string;
  readonly weight?: "Bolder";
  readonly size?: "Large" | "ExtraLarge";
}

interface RichTextBlock {
  readonly type: "RichTextBlock";
  readonly inlines: readonly TextRun[];
}

interface Table {
  readonly type: "Table";
  readonly columns: ReadonlyArray<{ readonly width: 1 }>;
  readonly firstRowAsHeaders: boolean;
  readonly showGridLines: boolean;
  readonly rows: ReadonlyArray<{
    readonly type: "TableRow";
    readonly cells: ReadonlyArray<{
      readonly type: "TableCell";
      readonly items: readonly RichTextBlock[];
    }>;
  }>;
}

type Element =
  | RichTextBlock
  | Table
  | { readonly type: "Image"; readonly url: string; readonly altText: string };

/** The attachment a message activity carries to show a card. */
export interface TeamsCardAttachment {
  readonly contentType: "application/vnd.microsoft.card.adaptive";
  readonly content: {
    readonly $schema: "http://adaptivecards.io/schemas/adaptive-card.json";
    readonly type: "AdaptiveCard";
    readonly version: "1.5";
    readonly body: readonly Element[];
    readonly actions?: ReadonlyArray<{
      readonly type: "Action.OpenUrl";
      readonly title: string;
      readonly url: string;
    }>;
  };
}

type RunStyle = Pick<TextRun, "weight" | "size">;
const run = (text: string, style: RunStyle = {}): TextRun => ({ type: "TextRun", text, ...style });
const block = (...inlines: TextRun[]): RichTextBlock => ({ type: "RichTextBlock", inlines });
const BOLD: RunStyle = { weight: "Bolder" };

function table(rows: ReadonlyArray<readonly TextRun[]>, header: boolean): Table {
  return {
    type: "Table",
    columns: (rows[0] ?? []).map(() => ({ width: 1 })),
    firstRowAsHeaders: header,
    showGridLines: header,
    rows: rows.map((cells) => ({
      type: "TableRow",
      cells: cells.map((cell) => ({ type: "TableCell", items: [block(cell)] })),
    })),
  };
}

function elementOf(section: Exclude<CardSection, { kind: "link" }>): Element {
  switch (section.kind) {
    case "text":
      return block(run(section.text));
    case "fields":
      return table(
        section.fields.map((field) => [run(field.label, BOLD), run(field.value)]),
        false,
      );
    case "metric":
      return block(
        run(`${section.label}\n`),
        run(metricText(section), { weight: "Bolder", size: "ExtraLarge" }),
      );
    case "table":
      return table(
        [
          section.columns.map((c) => run(c, BOLD)),
          ...section.rows.map((r) => r.map((c) => run(c))),
        ],
        true,
      );
    case "image":
      return { type: "Image", url: section.url, altText: section.alt };
  }
}

/** The Adaptive Card that shows `card`. Links become the card's actions, under everything else. */
export function teamsCard(card: CardSpec): TeamsCardAttachment {
  const links = card.sections.flatMap((section) =>
    section.kind === "link"
      ? [{ type: "Action.OpenUrl" as const, title: section.label, url: section.url }]
      : [],
  );
  const title =
    card.title !== undefined ? [block(run(card.title, { weight: "Bolder", size: "Large" }))] : [];
  return {
    contentType: "application/vnd.microsoft.card.adaptive",
    content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
      type: "AdaptiveCard",
      version: "1.5",
      body: [...title, ...card.sections.flatMap((s) => (s.kind === "link" ? [] : [elementOf(s)]))],
      ...(links.length > 0 ? { actions: links } : {}),
    },
  };
}

function over(what: string, size: number, limit: number): string[] {
  return size > limit ? [`${what} is ${size}, over the limit of ${limit} on Teams`] : [];
}

/** What Teams cannot show of a card. */
export const TEAMS_CARDS: CardCapability = {
  problems: (card) => [
    ...card.sections.flatMap((section, i) =>
      section.kind === "table"
        ? over(`section ${i + 1}: the number of columns`, section.columns.length, MAX_TABLE_COLUMNS)
        : [],
    ),
    ...over(
      "the number of links",
      card.sections.filter((s) => s.kind === "link").length,
      MAX_LINKS,
    ),
    // Microsoft counts the message as UTF-16.
    ...over(
      "the size of the card in bytes",
      JSON.stringify(teamsCard(card)).length * 2,
      MAX_CARD_BYTES,
    ),
  ],
};
