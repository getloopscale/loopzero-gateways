/**
 * `OutboundMessage.card` as a Telegram HTML message. Telegram has no card, so the title and labels are
 * bold, a table is monospaced text in `<pre>`, and links are buttons under the message. With a picture
 * the card is a photo and the text its caption, which holds less.
 */

import {
  type CardCapability,
  type CardSection,
  type CardSpec,
  cardTableText,
  metricText,
} from "loopzero-gateway";

/** Telegram counts both after it has read the HTML, so tags and entities do not count. */
const MAX_TEXT = 4096;
const MAX_CAPTION = 1024;

/** What a card is on Telegram: HTML, at most one picture, and the links as keyboard rows. */
export interface TelegramCard {
  readonly html: string;
  readonly photo?: string;
  readonly links: ReadonlyArray<ReadonlyArray<{ readonly text: string; readonly url: string }>>;
}

const escapeHtml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const bold = (text: string): string => `<b>${escapeHtml(text)}</b>`;

function sectionHtml(section: CardSection): string | undefined {
  switch (section.kind) {
    case "text":
      return escapeHtml(section.text);
    case "fields":
      return section.fields.map((f) => `${bold(`${f.label}:`)} ${escapeHtml(f.value)}`).join("\n");
    case "metric":
      return `${escapeHtml(section.label)}\n${bold(metricText(section))}`;
    case "table":
      return `<pre>${escapeHtml(cardTableText(section.columns, section.rows))}</pre>`;
    case "image":
    case "link":
      return undefined;
  }
}

/** `card` as Telegram shows it. */
export function telegramCard(card: CardSpec): TelegramCard {
  const texts = card.sections.map(sectionHtml).filter((html) => html !== undefined);
  const photo = card.sections.find((section) => section.kind === "image")?.url;
  return {
    html: [...(card.title !== undefined ? [bold(card.title)] : []), ...texts].join("\n\n"),
    ...(photo !== undefined ? { photo } : {}),
    links: card.sections.flatMap((s) =>
      s.kind === "link" ? [[{ text: s.label, url: s.url }]] : [],
    ),
  };
}

/** The length Telegram counts: the text left once tags and entities are read. */
function shownLength(html: string): number {
  return html.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt);/g, "&").length;
}

/** What Telegram cannot show of a card. */
export const TELEGRAM_CARDS: CardCapability = {
  problems: (card) => {
    const { html, photo } = telegramCard(card);
    const length = shownLength(html);
    const limit = photo === undefined ? MAX_TEXT : MAX_CAPTION;
    const images = card.sections.filter((section) => section.kind === "image").length;
    return [
      ...(images > 1 ? [`the card has ${images} images, and Telegram shows one`] : []),
      ...(length === 0 && photo === undefined
        ? ["Telegram needs a title or a section other than a link"]
        : []),
      ...(length > limit
        ? [
            `the text of the card is ${length} characters, over Telegram's limit of ${limit}${photo === undefined ? "" : " for a card with an image"}`,
          ]
        : []),
    ];
  },
};
