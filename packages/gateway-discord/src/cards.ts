/**
 * `OutboundMessage.card` as Discord embeds, with links as buttons under them. Limits are those of
 * docs.discord.com for embeds and link buttons, read on 2026-12-15.
 *
 * An embed always shows its title, description, fields and picture in that order, so a section that
 * would break the order of the card opens another embed.
 */

import {
  type CardCapability,
  type CardSection,
  type CardSpec,
  cardTableText,
  metricText,
} from "loopzero-gateway";

const MAX_TITLE = 256;
const MAX_DESCRIPTION = 4096;
const MAX_FIELDS = 25;
const MAX_FIELD_NAME = 256;
const MAX_FIELD_VALUE = 1024;
const MAX_EMBEDS = 10;
/** Titles, descriptions, field names and values of every embed of one message together. */
const MAX_TOTAL = 6000;
const MAX_BUTTONS_PER_ROW = 5;
const MAX_BUTTON_ROWS = 5;
const MAX_LABEL = 80;
const MAX_LINK_URL = 512;

interface Embed {
  title?: string;
  description?: string;
  fields?: Array<{ name: string; value: string; inline: true }>;
  image?: { url: string };
}

interface LinkButton {
  readonly type: 2;
  readonly style: 5;
  readonly label: string;
  readonly url: string;
}

/** What a message needs to show a card, in the shape `channel.send` takes. */
export interface DiscordCard {
  readonly embeds: Embed[];
  readonly components: Array<{ readonly type: 1; readonly components: LinkButton[] }>;
}

/** The characters Discord reads as markup anywhere in an embed. */
const escapeDiscord = (text: string): string => text.replace(/([\\*_`~|[\]<>])/g, "\\$1");

/** A code block; a backtick in a cell would close it, so it becomes a plain quote. */
const codeBlock = (text: string): string => `\`\`\`\n${text.replaceAll("`", "'")}\n\`\`\``;

function addDescription(embeds: Embed[], text: string): void {
  const last = embeds.at(-1);
  if (last === undefined || last.fields !== undefined || last.image !== undefined) {
    embeds.push({ description: text });
  } else {
    last.description = last.description === undefined ? text : `${last.description}\n\n${text}`;
  }
}

function addField(embeds: Embed[], label: string, value: string): void {
  const field = { name: escapeDiscord(label), value: escapeDiscord(value), inline: true as const };
  const last = embeds.at(-1);
  if (last === undefined || last.image !== undefined || (last.fields?.length ?? 0) === MAX_FIELDS) {
    embeds.push({ fields: [field] });
  } else {
    last.fields = [...(last.fields ?? []), field];
  }
}

function addImage(embeds: Embed[], url: string): void {
  const last = embeds.at(-1);
  if (last === undefined || last.image !== undefined) embeds.push({ image: { url } });
  else last.image = { url };
}

function addSection(embeds: Embed[], buttons: LinkButton[], section: CardSection): void {
  switch (section.kind) {
    case "text":
      addDescription(embeds, escapeDiscord(section.text));
      break;
    case "table":
      addDescription(embeds, codeBlock(cardTableText(section.columns, section.rows)));
      break;
    case "fields":
      for (const field of section.fields) addField(embeds, field.label, field.value);
      break;
    case "metric":
      addField(embeds, section.label, metricText(section));
      break;
    case "image":
      addImage(embeds, section.url);
      break;
    case "link":
      buttons.push({ type: 2, style: 5, label: section.label, url: section.url });
  }
}

/** The embeds and the link buttons that show `card`. */
export function discordCard(card: CardSpec): DiscordCard {
  const embeds: Embed[] = card.title !== undefined ? [{ title: escapeDiscord(card.title) }] : [];
  const buttons: LinkButton[] = [];
  for (const section of card.sections) addSection(embeds, buttons, section);
  const components: Array<{ type: 1; components: LinkButton[] }> = [];
  for (let at = 0; at < buttons.length; at += MAX_BUTTONS_PER_ROW) {
    components.push({ type: 1, components: buttons.slice(at, at + MAX_BUTTONS_PER_ROW) });
  }
  return { embeds, components };
}

function over(what: string, size: number, limit: number): string[] {
  return size > limit ? [`${what} is ${size}, over Discord's limit of ${limit}`] : [];
}

/** Every text of an embed that counts towards the total. */
function textsOf(embed: Embed): string[] {
  const fields = (embed.fields ?? []).flatMap((field) => [field.name, field.value]);
  return [embed.title ?? "", embed.description ?? "", ...fields];
}

function embedProblems(embed: Embed): string[] {
  return [
    ...over("the title length", embed.title?.length ?? 0, MAX_TITLE),
    ...over(
      "the length of the texts and tables between two other sections",
      embed.description?.length ?? 0,
      MAX_DESCRIPTION,
    ),
    ...(embed.fields ?? []).flatMap((field) => [
      ...over(
        `the label length of "${field.name.slice(0, 40)}"`,
        field.name.length,
        MAX_FIELD_NAME,
      ),
      ...over(
        `the value length of "${field.name.slice(0, 40)}"`,
        field.value.length,
        MAX_FIELD_VALUE,
      ),
    ]),
  ];
}

/** What Discord cannot show of a card. Lengths count the escaping Discord itself counts. */
export const DISCORD_CARDS: CardCapability = {
  problems: (card) => {
    const { embeds, components } = discordCard(card);
    const links = components.flatMap((row) => row.components);
    return [
      ...embeds.flatMap(embedProblems),
      ...links.flatMap((link) => [
        ...over(`the label length of the link "${link.label}"`, link.label.length, MAX_LABEL),
        ...over(`the url length of the link "${link.label}"`, link.url.length, MAX_LINK_URL),
      ]),
      ...over("the number of links", links.length, MAX_BUTTON_ROWS * MAX_BUTTONS_PER_ROW),
      ...over("the number of embeds the sections need", embeds.length, MAX_EMBEDS),
      ...over("the length of the whole card", embeds.flatMap(textsOf).join("").length, MAX_TOTAL),
    ];
  },
};
