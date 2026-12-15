import type { CardSpec, SendResult } from "loopzero-gateway";
import { cardSpecProblems } from "loopzero-gateway";
import type { CustomTool } from "loopzero-sdk";

/** Options of {@link renderCardTool}. */
export interface RenderCardToolOptions {
  /**
   * Sends to the conversation the turn answers, with the runner's checks and hooks:
   * `reply: context.reply`, from the context a message handler receives.
   */
  readonly reply: (text: string, options: { readonly card: CardSpec }) => Promise<SendResult>;
  /** The tool's name. Default `render_card`. */
  readonly name?: string;
}

const text = (description: string) => ({ type: "string", minLength: 1, description });
const section = (kind: string, properties: Record<string, unknown>, optional: string[] = []) => ({
  type: "object",
  properties: { kind: { const: kind }, ...properties },
  required: ["kind", ...Object.keys(properties).filter((name) => !optional.includes(name))],
  additionalProperties: false,
});

const INPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    title: text("A short title. Plain text, as is every text of the card."),
    sections: {
      type: "array",
      minItems: 1,
      description: "The parts of the card, in reading order.",
      items: {
        anyOf: [
          section("text", { text: text("A paragraph.") }),
          section("fields", {
            fields: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                properties: { label: text("The name."), value: text("The value.") },
                required: ["label", "value"],
                additionalProperties: false,
              },
            },
          }),
          section(
            "metric",
            {
              label: text("What is measured."),
              value: text("The number, with its unit."),
              change: text("How it moved, such as +12% this week."),
            },
            ["change"],
          ),
          section("table", {
            columns: { type: "array", minItems: 1, items: text("A column's name.") },
            rows: {
              type: "array",
              minItems: 1,
              items: { type: "array", items: { type: "string" } },
              description: "One list of cells per row, one cell per column.",
            },
          }),
          section("image", {
            url: text("A public http or https address."),
            alt: text("What the picture shows."),
          }),
          section("link", {
            label: text("The button's text."),
            url: text("The http or https address it opens."),
          }),
        ],
      },
    },
  },
  required: ["sections"],
  additionalProperties: false,
};

const DESCRIPTION =
  "Send the person a card: a title and sections of text, fields, one metric, a table, an image or a " +
  "link button, shown in the chat's own layout. Use it when the answer is a table, a set of values or " +
  "a number to notice. When it answers with problems, nothing was sent: fix them and call it again.";

/** What the model reads back: that the card went out, or what to change, or to answer in text. */
function answerOf(result: SendResult): Record<string, unknown> {
  if (result.ok) return { sent: true };
  const error = result.error;
  if (error?.code === "invalid_card") {
    return { sent: false, problems: error.problems ?? [error.message] };
  }
  if (error?.code === "cards_unsupported") {
    return { sent: false, reason: "This chat does not show cards. Answer in text instead." };
  }
  return { sent: false, reason: `The card was not delivered (${error?.code ?? "unknown"}).` };
}

/**
 * A tool the model calls to send a card to the conversation it is answering. A card that is malformed
 * or over the platform's limits is not sent, and the model gets every problem back to fix it.
 *
 * ```ts
 * const handler = createAgentHandler({
 *   agentFor: async (event, context) => {
 *     const tools = [renderCardTool({ reply: context.reply })];
 *     return { agent: await Agent.create({ ...options, tools }), release: () => {} };
 *   },
 * });
 * ```
 *
 * @public
 */
export function renderCardTool(options: RenderCardToolOptions): CustomTool {
  return {
    name: options.name ?? "render_card",
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    handler: async (input) => {
      const problems = cardSpecProblems(input);
      if (problems.length > 0) return JSON.stringify({ sent: false, problems });
      const result = await options.reply("", { card: input as unknown as CardSpec });
      return JSON.stringify(answerOf(result));
    },
  };
}
