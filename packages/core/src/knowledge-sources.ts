// Week 8: the knowledge sources (the Data Analyst Primer, Trestle's field
// definitions, the handbook's field table, the table schemas) as pieces the
// knowledge search can return whole. Pure text in, pieces out: reading the PDFs
// and the database happens in scripts/build-knowledge.ts, and the documents
// themselves never enter the repo.

export type KnowledgeSource = "primer" | "trestle" | "handbook" | "schema" | "market";

export type KnowledgeChunk = {
  /** Stable id, e.g. "primer:8", "trestle:ClosePrice", "handbook:rets_property.L_Keyword2", "schema:california_sold". */
  id: string;
  source: KnowledgeSource;
  /** Where the piece comes from, as the agent cites it, e.g. "Primer §8 Days on Market (DOM)". */
  title: string;
  /** What the agent reads; starts with the title so the piece makes sense alone. */
  text: string;
  /** Exact lookup keys (field names, the table name, an abbreviation such as "dom"), lower-case. */
  names: string[];
  /** Whether the piece may be sent to an embedding API (never for the handbook). */
  embed: boolean;
};

/**
 * Plain text from a PDF extraction: one space between words, no page headers or
 * footers (`furniture`, matched against whole trimmed lines), no form feeds, at
 * most one blank line in a row.
 */
export function cleanPdfText(text: string, furniture: RegExp[]): string {
  const lines = text
    .replace(/\n?\f\n?/g, "\n") // a page break joins the lines around it, so text running across pages stays one paragraph
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .filter((line) => !furniture.some((pattern) => pattern.test(line)));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
