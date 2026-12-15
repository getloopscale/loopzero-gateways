/**
 * How the core treats `OutboundMessage.card`: `GatewayRunner`'s `ctx.reply` and
 * `DeliveryRouter.send` refuse a card the adapter cannot show before any `sendMessage`, as they do
 * for buttons, so an adapter that never read the field cannot drop the card and report success.
 */

import type { BasePlatformAdapter, OutboundMessage, SendResult } from "../adapter/base.js";
import type { CardSection, CardSpec } from "../adapter/card.js";

/** The `card` of a request, or nothing when there is none. @internal */
export function cardOf(card: CardSpec | undefined): { card?: CardSpec } {
  return card != null ? { card } : {};
}

type Loose = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Loose =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

function isWebAddress(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** A problem for each of `names` that is not text in `value`. */
function missingText(value: Loose, names: readonly string[]): string[] {
  return names.filter((name) => !isText(value[name])).map((name) => `${name} must be text`);
}

function fieldProblems(section: Loose): string[] {
  const { fields } = section;
  if (!Array.isArray(fields) || fields.length === 0) return ["fields must list at least one field"];
  return fields.flatMap((field: unknown, i) =>
    (isRecord(field) ? missingText(field, ["label", "value"]) : ["must have label and value"]).map(
      (problem) => `field ${i + 1}: ${problem}`,
    ),
  );
}

function tableProblems(section: Loose): string[] {
  const { columns, rows } = section;
  if (!Array.isArray(columns) || columns.length === 0 || !columns.every(isText)) {
    return ["columns must list at least one name"];
  }
  if (!Array.isArray(rows) || rows.length === 0) return ["rows must list at least one row"];
  return rows.flatMap((row: unknown, i) =>
    Array.isArray(row) &&
    row.length === columns.length &&
    row.every((cell) => typeof cell === "string")
      ? []
      : [`row ${i + 1} must have ${columns.length} text cells, one per column`],
  );
}

const webAddress = (section: Loose): string[] =>
  isWebAddress(section.url) ? [] : ["url must be an http or https address"];

const CHECKS: Readonly<Record<CardSection["kind"], (section: Loose) => string[]>> = {
  text: (section) => missingText(section, ["text"]),
  fields: fieldProblems,
  metric: (section) => [
    ...missingText(section, ["label", "value"]),
    ...(section.change === undefined ? [] : missingText(section, ["change"])),
  ],
  table: tableProblems,
  image: (section) => [...webAddress(section), ...missingText(section, ["alt"])],
  link: (section) => [...missingText(section, ["label"]), ...webAddress(section)],
};

function sectionProblems(section: unknown): string[] {
  const kind = isRecord(section) ? section.kind : undefined;
  if (!isRecord(section) || typeof kind !== "string" || !Object.hasOwn(CHECKS, kind)) {
    return [`kind must be one of ${Object.keys(CHECKS).join(", ")}`];
  }
  return CHECKS[kind as CardSection["kind"]](section);
}

/**
 * What is malformed in `card`, one sentence per problem; empty when it is a {@link CardSpec}. It takes
 * any value, so a card a model wrote can be checked as it came.
 */
export function cardSpecProblems(card: unknown): readonly string[] {
  if (!isRecord(card)) return ["the card must be an object with a list of sections"];
  const title = card.title === undefined || isText(card.title) ? [] : ["the title must be text"];
  if (!Array.isArray(card.sections) || card.sections.length === 0) {
    return [...title, "sections must list at least one section"];
  }
  return [
    ...title,
    ...card.sections.flatMap((section: unknown, i) =>
      sectionProblems(section).map((problem) => `section ${i + 1}: ${problem}`),
    ),
  ];
}

/**
 * `cards_unsupported` when `outbound` carries a card and `adapter` declares no `capabilities.cards`;
 * `invalid_card`, with every problem in `error.problems`, when the card is malformed, over a limit of
 * the platform, or sent with attachments. Otherwise `undefined`. It makes no platform call.
 */
export function refuseUnsupportedCard(
  adapter: BasePlatformAdapter,
  outbound: OutboundMessage,
): SendResult | undefined {
  const { card } = outbound;
  if (card == null) return undefined;
  const support = adapter.capabilities.cards;
  if (support === undefined) {
    const message = `${adapter.platform} adapter cannot send cards`;
    return { ok: false, error: { code: "cards_unsupported", message } };
  }
  const malformed = cardSpecProblems(card);
  const problems = malformed.length > 0 ? malformed : support.problems(card);
  const attached = outbound.attachments != null && outbound.attachments.length !== 0;
  const all = attached ? [...problems, "a card cannot go with attachments"] : problems;
  if (all.length === 0) return undefined;
  return { ok: false, error: { code: "invalid_card", message: all.join("; "), problems: all } };
}
