/**
 * A card: one description of a structured message, drawn by each platform in its own layout.
 *
 * Every string is plain text. An adapter escapes what its platform would read as markup, so a value
 * a model or a database wrote shows as written.
 */

/** A name and its value, shown together. */
export interface CardField {
  readonly label: string;
  readonly value: string;
}

/** One part of a card, told apart by `kind` and drawn in the order given. */
export type CardSection =
  /** A paragraph. */
  | { readonly kind: "text"; readonly text: string }
  /** Short facts, such as an order's number, date and status. */
  | { readonly kind: "fields"; readonly fields: ReadonlyArray<CardField> }
  /** One number to notice, with how it moved (`+12% this week`). */
  | {
      readonly kind: "metric";
      readonly label: string;
      readonly value: string;
      readonly change?: string;
    }
  /** A table. Every row has one cell per column; a cell may be empty. */
  | {
      readonly kind: "table";
      readonly columns: ReadonlyArray<string>;
      readonly rows: ReadonlyArray<ReadonlyArray<string>>;
    }
  /** A picture the platform downloads from a public `http` or `https` address. */
  | { readonly kind: "image"; readonly url: string; readonly alt: string }
  /** A button that opens an `http` or `https` address. */
  | { readonly kind: "link"; readonly label: string; readonly url: string };

/** What a card says: an optional title and at least one section. */
export interface CardSpec {
  readonly title?: string;
  readonly sections: ReadonlyArray<CardSection>;
}

/** How an adapter draws cards. An adapter without one refuses every card. */
export interface CardCapability {
  /**
   * What keeps this platform from showing `card`, one sentence per problem, each naming the section
   * and the limit it passes; empty when the card can be sent. `card` is already well formed.
   */
  problems(card: CardSpec): readonly string[];
}
