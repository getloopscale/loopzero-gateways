import type { CardSection, CardSpec } from "../adapter/card.js";

function sectionText(section: CardSection): string {
  switch (section.kind) {
    case "text":
      return section.text;
    case "fields":
      return section.fields.map((field) => `${field.label}: ${field.value}`).join("\n");
    case "metric":
      return `${section.label}: ${metricText(section)}`;
    case "table":
      return section.rows
        .map((row) => row.map((cell, i) => `${section.columns[i]}: ${cell}`).join(", "))
        .join("\n");
    case "image":
      return `${section.alt}: ${section.url}`;
    case "link":
      return `${section.label}: ${section.url}`;
  }
}

/** A metric's value with how it moved: `42 (+12%)`. */
export function metricText(metric: { readonly value: string; readonly change?: string }): string {
  return metric.change === undefined ? metric.value : `${metric.value} (${metric.change})`;
}

/**
 * The whole card as plain text: what a notification shows, and what to send on a platform that has no
 * cards. A table becomes one line per row, which reads well in any font.
 */
export function cardPlainText(card: CardSpec): string {
  return [
    ...(card.title !== undefined ? [card.title] : []),
    ...card.sections.map(sectionText),
  ].join("\n\n");
}

/** A table aligned with spaces, for a platform that has only monospaced text to draw one with. */
export function cardTableText(
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
): string {
  // A line break in a cell would end the row, so it becomes a space.
  const lines = [columns, ...rows].map((row) =>
    row.map((cell) => cell.replace(/\s+/g, " ").trim()),
  );
  const widths = columns.map((_, i) => Math.max(...lines.map((row) => [...(row[i] ?? "")].length)));
  const draw = (row: readonly string[]): string =>
    row
      .map((cell, i) => cell + " ".repeat((widths[i] ?? 0) - [...cell].length))
      .join("  ")
      .trimEnd();
  const rule = widths.map((width) => "-".repeat(width)).join("  ");
  return [draw(lines[0] ?? []), rule, ...lines.slice(1).map(draw)].join("\n");
}
