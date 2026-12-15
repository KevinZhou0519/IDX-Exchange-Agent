// Week 8: the knowledge sources (the Data Analyst Primer, Trestle's field
// definitions, the handbook's field table, the table schemas, market
// summaries) as pieces the knowledge search can return whole. Pure data in,
// pieces out: reading the PDFs and the database happens in
// scripts/build-knowledge.ts, and the documents themselves never enter the repo.
import type { MarketReport } from "./market.ts";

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

/** A Primer section longer than this is split at its sub-headings. */
const PRIMER_PIECE_CHARS = 2_000;

type Part = { heading?: string; lines: string[] };

const piece = (id: string, source: KnowledgeSource, title: string, body: string[], names: string[], embed = true): KnowledgeChunk => ({
  id,
  source,
  title,
  text: [title, ...body].join("\n").trim(),
  names,
  embed,
});

const sizeOf = (part: Part) => part.lines.join("\n").length + (part.heading?.length ?? 0);

/** A short title-like line right after a finished sentence ("…area." then "What Is an MLS?"); table cells don't follow a sentence. */
function isSubHeading(line: string, previous: string | undefined): boolean {
  return line.length <= 60 && /^[A-Z]/.test(line) && !/[.,:;]$/.test(line) && /[.!?]$/.test(previous ?? "");
}

/** Splits a long section at its sub-headings, then joins neighbours back while they fit. */
function splitSection(lines: string[]): Part[] {
  if (lines.join("\n").length <= PRIMER_PIECE_CHARS) return [{ lines }];
  const parts: Part[] = [{ lines: [] }];
  lines.forEach((line, i) => {
    if (i > 0 && isSubHeading(line, lines[i - 1])) parts.push({ heading: line, lines: [] });
    else parts.at(-1)!.lines.push(line);
  });
  const joined: Part[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (last && sizeOf(last) + sizeOf(part) <= PRIMER_PIECE_CHARS) last.lines.push(...(part.heading ? [part.heading] : []), ...part.lines);
    else joined.push(part);
  }
  return joined;
}

/**
 * The Primer as pieces: the text before section 1, then one piece per numbered
 * section ("8. Days on Market (DOM)"), long ones split at sub-headings. A
 * number only starts a section when it is the next one and the line reads like
 * a title, so a numbered list inside a section stays in it.
 */
export function primerChunks(text: string): KnowledgeChunk[] {
  const sections: { n: number; title: string; lines: string[] }[] = [{ n: 0, title: "", lines: [] }];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const heading = /^(\d{1,2})\.\s+(\S.*)$/.exec(line);
    const next = sections.at(-1)!.n + 1;
    if (heading && Number(heading[1]) === next && heading[2].length <= 70 && !heading[2].endsWith(".")) {
      sections.push({ n: next, title: heading[2], lines: [] });
    } else sections.at(-1)!.lines.push(line);
  }
  return sections.flatMap(({ n, title, lines }) => {
    if (n === 0) return lines.length ? [piece("primer:0", "primer", "Primer: introduction", lines, [])] : [];
    const names = [...title.matchAll(/\(([A-Z]{2,6})\)/g)].map((m) => m[1].toLowerCase());
    const base = `Primer §${n} ${title}`;
    const parts = splitSection(lines);
    if (parts.length === 1) return [piece(`primer:${n}`, "primer", base, lines, names)];
    return parts.map((part, i) => piece(`primer:${n}.${i + 1}`, "primer", part.heading ? `${base}: ${part.heading}` : base, part.lines, names));
  });
}

const TRESTLE_TYPE = "(String|Int32|Int64|Decimal|Boolean|DateTime|DateTimeOffset|Enum)";
/** "Name [PickList] Type [Size] [definition…]". */
const TRESTLE_FIELD = new RegExp(`^([A-Z][A-Za-z0-9]+)(?: ([A-Z][A-Za-z0-9]+))? ${TRESTLE_TYPE}(?: (\\d+(?:\\.\\d+)?))?(?: (.*))?$`);
/** "Name PickList", with "Enum" alone on the next line. */
const TRESTLE_ENUM_NAME = /^([A-Z][A-Za-z0-9]+) ([A-Z][A-Za-z0-9]+)$/;
/** Lines repeated on every page or marking key fields; never part of a definition. */
const TRESTLE_FURNITURE = new Set(["GET", "Field Type Size Description", "InKey", "Key InKey", "Name Target"]);

type TrestleField = { name: string; type: string; size?: string; list?: string; definition: string[] };

/**
 * Trestle's field list as pieces: the text before "Fields" as one intro piece,
 * then one piece per field, "ClosePrice (Decimal 14.2): The amount …". Stops at
 * the "Expands" list that follows the fields.
 */
export function trestleChunks(text: string): KnowledgeChunk[] {
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !TRESTLE_FURNITURE.has(l));
  const start = lines.indexOf("Fields");
  const end = lines.indexOf("Expands", start);
  const intro = start < 0 ? [] : lines.slice(0, start);
  const body = lines.slice(start + 1, end < 0 ? undefined : end);
  const fields: TrestleField[] = [];
  for (let i = 0; i < body.length; i++) {
    const line = body[i];
    const field = TRESTLE_FIELD.exec(line);
    const enumName = !field && body[i + 1] === "Enum" ? TRESTLE_ENUM_NAME.exec(line) : null;
    if (field) {
      const [, name, list, type, size, rest] = field;
      fields.push({ name, type, size, list, definition: rest ? [rest] : [] });
    } else if (enumName) {
      fields.push({ name: enumName[1], type: "Enum", list: enumName[2], definition: [] });
      i++; // the "Enum" line
    } else fields.at(-1)?.definition.push(line);
  }
  const resource = intro[0]?.split(" ")[0] ?? "Property";
  const introTitle = `Trestle: about the ${resource} resource`;
  return [
    ...(intro.length ? [piece("trestle:intro", "trestle", introTitle, intro, [])] : []),
    ...fields.map(({ name, type, size, list, definition }) => {
      const kind = [type, list ?? size].filter(Boolean).join(" ");
      return piece(`trestle:${name}`, "trestle", `Trestle field ${name}`, [`${name} (${kind}): ${definition.join(" ")}`.trim()], [name.toLowerCase()]);
    }),
  ];
}

const SQL_TYPE = "(INT|BIGINT|VARCHAR|TEXT|MEDIUMTEXT|LONGTEXT|DATE|DATETIME|DOUBLE|DECIMAL\\(\\d+,\\d+\\))( PK)?";
const HANDBOOK_ROW = new RegExp(`^([A-Za-z_][A-Za-z0-9_]*) ${SQL_TYPE}(?: (.*))?$`);
/** The rest of a row whose column name was wrapped onto the lines above it. */
const HANDBOOK_ROW_REST = new RegExp(`^${SQL_TYPE}(?: (.*))?$`);
const HANDBOOK_TABLE = /^(rets_property|california_sold) — /;
/** A line with no spaces: a piece of a wrapped column name, or a one-word end of a description. */
const ONE_WORD = /^\S+$/;

type HandbookRow = { table: string; name: string; type: string; description: string[] };

/**
 * The handbook's schema tables as pieces, one per column: "rets_property.L_Keyword2
 * (INT): Bedrooms total". Names the PDF wrapped mid-word ("…DirectPho" / "ne") are
 * joined when the next line starts with a type; a one-word line before a whole row
 * ends the previous description instead. Given the database's column names per
 * table, a wrapped name is the fragments that spell a real column, and a line that
 * only looks like a row ("as DATE values …") stays description.
 * Never embedded: the handbook is confidential.
 */
export function handbookChunks(text: string, columns?: Record<string, string[]>): KnowledgeChunk[] {
  const rows: HandbookRow[] = [];
  let table: string | undefined;
  let pending: string[] = [];
  const known = () => (table && columns?.[table] ? new Set(columns[table].map((c) => c.toLowerCase())) : null);
  /** Where the fragments of a wrapped name start in `pending` (with `tail` after them), or -1. */
  const realNameStart = (names: Set<string>, tail = "") =>
    pending.findIndex((_, i) => names.has((pending.slice(i).join("") + tail).toLowerCase()));
  const continueDescription = (words: string[]) => {
    if (words.length) rows.at(-1)?.description.push(...words);
  };
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    if (line === "Key Join Pattern") break; // the prose after the tables
    const heading = HANDBOOK_TABLE.exec(line);
    if (heading) {
      continueDescription(pending.splice(0));
      table = heading[1];
      continue;
    }
    if (!table || line === "Column Type Description") continue;
    const row = HANDBOOK_ROW.exec(line);
    const rest = !row && pending.length ? HANDBOOK_ROW_REST.exec(line) : null;
    const names = known();
    if (row && names && !names.has(row[1].toLowerCase())) {
      // Not a column: the end of a name wrapped onto the lines above, or a description line.
      const start = realNameStart(names, row[1]);
      continueDescription(pending.splice(0, start < 0 ? pending.length : start));
      if (start < 0) continueDescription([line]);
      else rows.push({ table, name: pending.splice(0).join("") + row[1], type: row[2] + (row[3] ?? ""), description: row[4] ? [row[4]] : [] });
    } else if (row) {
      continueDescription(pending.splice(0));
      rows.push({ table, name: row[1], type: row[2] + (row[3] ?? ""), description: row[4] ? [row[4]] : [] });
    } else if (rest) {
      // The fragments spelling a real column; without the column names, the last capitalised fragment.
      // One-word lines before the name end the previous description.
      const real = names ? realNameStart(names) : -1;
      const first = real >= 0 ? real : pending.findLastIndex((word) => /^[A-Z]/.test(word));
      continueDescription(pending.splice(0, Math.max(first, 0)));
      rows.push({ table, name: pending.splice(0).join(""), type: rest[1] + (rest[2] ?? ""), description: rest[3] ? [rest[3]] : [] });
    } else if (ONE_WORD.test(line)) pending.push(line);
    else {
      continueDescription(pending.splice(0));
      continueDescription([line]);
    }
  }
  continueDescription(pending);
  return rows.map(({ table: t, name, type, description }) =>
    piece(
      `handbook:${t}.${name}`,
      "handbook",
      `Handbook: ${t}.${name}`,
      [`${t}.${name} (${type}): ${description.join(" ")}`.trim()],
      [name.toLowerCase(), `${t}.${name}`.toLowerCase()],
      false,
    ),
  );
}

/**
 * A table's every column, with its type, in table order, read from the database:
 * the answer to "What columns are in california_sold?" in one piece, with the
 * count from the database rather than from a document.
 */
export function schemaChunk(table: string, columns: { name: string; type: string }[]): KnowledgeChunk {
  const list = columns.map((c) => `${c.name} (${c.type})`).join(", ");
  return piece(`schema:${table}`, "schema", `Schema of ${table} (from the database)`, [`${table} has ${columns.length} columns: ${list}.`], [table.toLowerCase()]);
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

/**
 * A dated market summary for one city, from the Week 5 market report: for
 * "What did the Irvine market look like?". Numbers it lacks are left out, and
 * it points to market_report for current numbers. Its name is the city, so the
 * search can keep it for questions that name the city.
 */
export function marketChunk(report: MarketReport, madeOn: string): KnowledgeChunk {
  const o = report.overall;
  const s = report.supply;
  const say = (label: string, value: number | null, format: (n: number) => string) => (value === null ? [] : [`${label} ${format(value)}.`]);
  const sales = [
    `Sales from ${report.window.first} to ${report.window.last}: ${o.sales.toLocaleString("en-US")} homes sold.`,
    ...say("Median price", o.medianPrice, usd),
    ...say("Median price per square foot", o.medianPricePerSqft, usd),
    ...say("Median days on market", o.medianDaysOnMarket, String),
    ...say("Median sale-to-list ratio", o.medianSaleToListPct, (n) => `${n}%`),
    ...say("Sold over asking", o.soldOverAskingPct, (n) => `${n}%`),
    ...say("Sold after a price cut", o.soldAfterPriceCutPct, (n) => `${n}%`),
  ].join(" ");
  const supply = [
    `Homes for sale now: ${s.activeListings.toLocaleString("en-US")}.`,
    ...say("About", s.salesPerMonth, (n) => `${n} sales a month`),
    ...say("About", s.monthsOfSupply, (n) => `${n} months of supply`),
  ].join(" ");
  const title = `Market summary: ${report.city}`;
  return piece(`market:${report.city.toLowerCase()}`, "market", title, [sales, supply, `Snapshot made ${madeOn}; for current numbers use market_report.`], [
    report.city.toLowerCase(),
  ]);
}
