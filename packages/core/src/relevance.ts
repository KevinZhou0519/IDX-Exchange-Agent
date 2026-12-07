// Scoring helpers for the description-search test set: a person marks which
// listings fit each description, and each ranking is scored on its top 5.

/** Share of the first k results that are relevant; places a short list doesn't fill count as misses. */
export function precisionAt(ranked: string[], relevant: Set<string>, k: number): number {
  return ranked.slice(0, k).filter((id) => relevant.has(id)).length / k;
}

/**
 * Share of 3-word sequences two remarks must have in common to count as one
 * listing shown twice. On real listings in four cities, different texts at or
 * above this overlap were relistings or near-copies with a few words changed.
 */
const SIMILAR_REMARKS = 0.6;

function shingles(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const out = new Set<string>();
  for (let i = 0; i + 2 < words.length; i++) out.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  return out;
}

/** True when two remarks are the same text, or the same text with a few words changed. Empty remarks never match. */
export function similarRemarks(a: string, b: string): boolean {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;
  const x = shingles(a);
  const y = shingles(b);
  if (!x.size || !y.size) return false;
  let shared = 0;
  for (const s of x) if (y.has(s)) shared++;
  return shared / (x.size + y.size - shared) >= SIMILAR_REMARKS;
}

/** The first k ids, skipping any whose description repeats an earlier one (as the search shows them). */
export function topDistinct(ids: string[], textOf: (id: string) => string, k: number): string[] {
  const shown: string[] = [];
  const out: string[] = [];
  for (const id of ids) {
    const text = textOf(id);
    if (shown.some((earlier) => similarRemarks(earlier, text))) continue;
    shown.push(text);
    out.push(id);
    if (out.length === k) break;
  }
  return out;
}

export type QueryLabels = { judged: Set<string>; relevant: Set<string> };

/**
 * Reads a labelling file: a `## <queryId> · ...` heading per description, then one
 * `- [ ] <listingId> | ...` line per listing, with [x] marking a listing that fits.
 */
export function parseLabels(markdown: string): Map<string, QueryLabels> {
  const labels = new Map<string, QueryLabels>();
  let current: QueryLabels | undefined;
  for (const line of markdown.split("\n")) {
    const heading = /^## (\S+)/.exec(line);
    if (heading) {
      current = { judged: new Set(), relevant: new Set() };
      labels.set(heading[1], current);
      continue;
    }
    const item = /^- \[([ xX])\] (\S+)/.exec(line);
    if (!item) continue;
    if (!current) throw new Error(`Listing line before any query heading: ${line.slice(0, 40)}`);
    current.judged.add(item[2]);
    if (item[1] !== " ") current.relevant.add(item[2]);
  }
  return labels;
}
