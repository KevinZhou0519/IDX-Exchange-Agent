// Scoring helpers for the description-search test set: a person marks which
// listings fit each description, and each ranking is scored on its top 5.

/** Share of the first k results that are relevant; places a short list doesn't fill count as misses. */
export function precisionAt(ranked: string[], relevant: Set<string>, k: number): number {
  return ranked.slice(0, k).filter((id) => relevant.has(id)).length / k;
}

/** The first k ids, skipping any whose description repeats an earlier one (as the search shows them). */
export function topDistinct(ids: string[], textOf: (id: string) => string, k: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const key = textOf(id).trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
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
