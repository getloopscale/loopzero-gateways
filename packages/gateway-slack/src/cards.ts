/**
 * `OutboundMessage.card` as Block Kit blocks. Limits and shapes are those of docs.slack.dev for each
 * block, read on 2026-12-15.
 */

import { type CardCapability, type CardSection, type CardSpec, metricText } from "loopzero-gateway";

/** A message holds at most 50 blocks. */
export const SLACK_MAX_BLOCKS = 50;
const MAX_TITLE = 150;
const MAX_TEXT = 3000;
const MAX_FIELDS_PER_BLOCK = 10;
const MAX_FIELD = 2000;
/** The header row counts. */
const MAX_TABLE_ROWS = 100;
const MAX_TABLE_COLUMNS = 20;
/** Across every table of one message. */
const MAX_TABLE_CHARS = 10_000;
const MAX_URL = 3000;
const MAX_ALT = 2000;
const MAX_BUTTON_LABEL = 75;

type PlainText = { readonly type: "plain_text"; readonly text: string };
type Markdown = { readonly type: "mrkdwn"; readonly text: string; readonly verbatim: true };
type TableCell =
  | { readonly type: "raw_text"; readonly text: string }
  | {
      readonly type: "rich_text";
      readonly elements: readonly [
        {
          readonly type: "rich_text_section";
          readonly elements: readonly [
            {
              readonly type: "text";
              readonly text: string;
              readonly style: { readonly bold: true };
            },
          ];
        },
      ];
    };

/** The blocks only a card uses. */
export type SlackCardBlock =
  | { readonly type: "header"; readonly text: PlainText }
  | { readonly type: "section"; readonly text: PlainText }
  | { readonly type: "section"; readonly fields: readonly Markdown[] }
  | { readonly type: "table"; readonly rows: ReadonlyArray<readonly TableCell[]> }
  | { readonly type: "image"; readonly image_url: string; readonly alt_text: string }
  | {
      readonly type: "actions";
      readonly elements: ReadonlyArray<{
        readonly type: "button";
        readonly action_id: string;
        readonly text: PlainText;
        readonly url: string;
      }>;
    };

const plain = (text: string): PlainText => ({ type: "plain_text", text });

/** The three characters Slack reads as control sequences in `mrkdwn`. */
const escapeSlack = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function field(label: string, value: string): Markdown {
  return { type: "mrkdwn", text: `*${escapeSlack(label)}*\n${escapeSlack(value)}`, verbatim: true };
}

function fieldBlocks(fields: readonly Markdown[]): SlackCardBlock[] {
  const blocks: SlackCardBlock[] = [];
  for (let at = 0; at < fields.length; at += MAX_FIELDS_PER_BLOCK) {
    blocks.push({ type: "section", fields: fields.slice(at, at + MAX_FIELDS_PER_BLOCK) });
  }
  return blocks;
}

const headerCell = (text: string): TableCell => ({
  type: "rich_text",
  elements: [
    { type: "rich_text_section", elements: [{ type: "text", text, style: { bold: true } }] },
  ],
});

function sectionBlocks(section: CardSection, at: number): SlackCardBlock[] {
  switch (section.kind) {
    case "text":
      return [{ type: "section", text: plain(section.text) }];
    case "fields":
      return fieldBlocks(section.fields.map((f) => field(f.label, f.value)));
    case "metric":
      return fieldBlocks([field(section.label, metricText(section))]);
    case "table": {
      // Slack documents no empty cell, so one is sent as a space.
      const rows = section.rows.map((row) =>
        row.map((text): TableCell => ({ type: "raw_text", text: text === "" ? " " : text })),
      );
      return [{ type: "table", rows: [section.columns.map(headerCell), ...rows] }];
    }
    case "image":
      return [{ type: "image", image_url: section.url, alt_text: section.alt }];
    case "link": {
      const button = { type: "button" as const, action_id: `link-${at}`, url: section.url };
      return [{ type: "actions", elements: [{ ...button, text: plain(section.label) }] }];
    }
  }
}

/** The blocks of `card`, in reading order. */
export function cardBlocks(card: CardSpec): SlackCardBlock[] {
  return [
    ...(card.title !== undefined ? [{ type: "header" as const, text: plain(card.title) }] : []),
    ...card.sections.flatMap(sectionBlocks),
  ];
}

function over(what: string, size: number, limit: number): string[] {
  return size > limit ? [`${what} is ${size}, over Slack's limit of ${limit}`] : [];
}

function tableChars(section: CardSection): number {
  if (section.kind !== "table") return 0;
  return [section.columns, ...section.rows].flat().reduce((sum, cell) => sum + cell.length, 0);
}

function sectionProblems(section: CardSection): string[] {
  switch (section.kind) {
    case "text":
      return over("the text length", section.text.length, MAX_TEXT);
    case "fields":
      return section.fields.flatMap((f, i) =>
        over(`the length of field ${i + 1}`, field(f.label, f.value).text.length, MAX_FIELD),
      );
    case "metric":
      return over(
        "the metric length",
        field(section.label, metricText(section)).text.length,
        MAX_FIELD,
      );
    case "table":
      return [
        ...over("the number of rows, with the header,", section.rows.length + 1, MAX_TABLE_ROWS),
        ...over("the number of columns", section.columns.length, MAX_TABLE_COLUMNS),
      ];
    case "image":
      return [
        ...over("the url length", section.url.length, MAX_URL),
        ...over("the alt length", section.alt.length, MAX_ALT),
      ];
    case "link":
      return [
        ...over("the label length", section.label.length, MAX_BUTTON_LABEL),
        ...over("the url length", section.url.length, MAX_URL),
      ];
  }
}

/** What Slack cannot show of a card. One block is left for the message's own text. */
export const SLACK_CARDS: CardCapability = {
  problems: (card) => [
    ...over("the title length", card.title?.length ?? 0, MAX_TITLE),
    ...card.sections.flatMap((section, i) =>
      sectionProblems(section).map((problem) => `section ${i + 1}: ${problem}`),
    ),
    ...over(
      "the number of characters in tables",
      card.sections.reduce((sum, section) => sum + tableChars(section), 0),
      MAX_TABLE_CHARS,
    ),
    ...over("the number of blocks", cardBlocks(card).length, SLACK_MAX_BLOCKS - 1),
  ],
};
