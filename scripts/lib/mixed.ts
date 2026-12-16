// Checks for eval turns where one message needs several tools (Week 9).

/** Expected tools ("a|b" = either) that none of the calls met. */
export function missingTools(called: string[], expected: string[]): string[] {
  return expected.filter((entry) => !entry.split("|").some((tool) => called.includes(tool)));
}

/**
 * Whether each pattern appears in the reply, in the given order; lines with
 * "In short" are skipped, since the summary may mention any section.
 * Returns the first problem, or null.
 */
export function outOfOrder(reply: string, patterns: string[]): string | null {
  const body = reply
    .split("\n")
    .filter((line) => !/\bIn short\b/i.test(line))
    .join("\n");
  const positions = patterns.map((p) => body.search(new RegExp(p, "i")));
  const missing = positions.findIndex((at) => at < 0);
  if (missing >= 0) return `missing /${patterns[missing]}/`;
  const wrong = positions.findIndex((at, i) => i > 0 && at < positions[i - 1]);
  return wrong > 0 ? `/${patterns[wrong]}/ before /${patterns[wrong - 1]}/` : null;
}

/** Tool calls allowed in one turn before it counts as looping: two per expected tool, at least `base`. */
export function callLimit(expectedTools: number, base: number): number {
  return Math.max(base, expectedTools * 2);
}
