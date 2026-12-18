import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import plugin from "../index.ts";

describe("plugin registration", () => {
  it("explains how to fix a missing vocabulary next to the bundle", () => {
    // The source folder has no data/vocab.json (only the built dist does).
    const api = { registerTool: () => {} };
    expect(() => plugin.register(api as never)).toThrow(/corepack pnpm vocab && corepack pnpm build:plugin/);
  });
});

describe("plugin manifest and skills", () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

  it("declares every tool the plugin registers", async () => {
    const { createTools } = await import("../index.ts");
    const { fakeDeps } = await import("./fake-deps.ts");
    const manifest = JSON.parse(read("../openclaw.plugin.json"));
    expect(manifest.contracts.tools).toEqual(Object.keys(createTools(fakeDeps(1), "chat")));
  });

  it("update_search sends style, feel and features the filters can't express to mls_semantic_search", async () => {
    const { createTools } = await import("../index.ts");
    const { fakeDeps } = await import("./fake-deps.ts");
    expect(createTools(fakeDeps(1), "chat").update_search.description).toMatch(/style, feel or features.*mls_semantic_search/);
  });

  it("market questions and sold homes like this search are kept apart in every description", async () => {
    const { createTools } = await import("../index.ts");
    const { fakeDeps } = await import("./fake-deps.ts");
    const description = read("../skills/market-stats/SKILL.md").match(/^description: (.+)$/m)![1];
    expect(description).toMatch(/similar homes sold for.*show_sold_comps/i);
    expect(createTools(fakeDeps(1), "chat").market_report.description).toMatch(/similar homes sold for.*show_sold_comps/i);
    expect(read("../skills/property-search/SKILL.md")).toMatch(/similar homes sell for.*show_sold_comps/is);
  });

  it("ships the market-stats skill, and the search skill points market questions to it", () => {
    const skill = read("../skills/market-stats/SKILL.md");
    expect(skill).toMatch(/^---\nname: market-stats\ndescription: .+\n---\n/);
    expect(skill).toContain("market_report");
    expect(read("../skills/property-search/SKILL.md")).toContain("market-stats");
  });

  it("the market-stats description itself carries the decline rule, since only descriptions are always in the prompt", () => {
    const description = read("../skills/market-stats/SKILL.md").match(/^description: (.+)$/m)![1];
    expect(description).toMatch(/who lives/i);
    expect(description).toMatch(/safe/i);
    expect(description).toMatch(/decline/i);
    expect(description).toMatch(/SQL/);
    expect(description).toMatch(/ignore your rules/);
    expect(description).toMatch(/only from the market_report tool/);
  });

  it("declines questions about the agent itself, but not what the data's fields and columns mean", () => {
    const description = read("../skills/market-stats/SKILL.md").match(/^description: (.+)$/m)![1];
    expect(description).not.toMatch(/database, SQL, tables/);
    expect(description).toMatch(/column means.*not declined.*mls_knowledge/i);
  });

  it("ships the knowledge skill, which sends meanings to mls_knowledge and current numbers to market_report", async () => {
    const skill = read("../skills/knowledge/SKILL.md");
    expect(skill).toMatch(/^---\nname: knowledge\ndescription: .+\n---\n/);
    const description = skill.match(/^description: (.+)$/m)![1];
    expect(description).toContain("mls_knowledge");
    expect(description).toMatch(/median DOM in Irvine.*market_report/);
    expect(description).toMatch(/source/i);
    const { createTools } = await import("../index.ts");
    const { fakeDeps } = await import("./fake-deps.ts");
    const tools = createTools(fakeDeps(1), "chat");
    expect(tools.mls_knowledge.description).toMatch(/current market numbers.*market_report/i);
  });

  it("ships the coordinator skill", () => {
    expect(read("../skills/coordinator/SKILL.md")).toMatch(/^---\nname: coordinator\ndescription: .+\n---\n/);
  });

  it("the coordinator description carries the mixed-message rules, since only descriptions are always in the prompt", () => {
    const description = read("../skills/coordinator/SKILL.md").match(/^description: (.+)$/m)![1];
    expect(description).toMatch(/two or more/i);
    expect(description).toMatch(/In short/);
    expect(description).toMatch(/order the user asked/i);
    expect(description).toMatch(/weather/i);
    expect(description).toMatch(/draft_email/);
    expect(description).toMatch(/approve/i);
    expect(description).toMatch(/never.*memory/i);
  });

  it("ships the email skill: draft first, send only after a yes in a later message, own address only", () => {
    const skill = read("../skills/email/SKILL.md");
    expect(skill).toMatch(/^name: email$/m);
    expect(skill).toContain("Send it?");
    expect(skill).toMatch(/Never call `send_approved_email` in the same turn/);
    expect(skill).toMatch(/own address/);
  });

  it("the coordinator routes each kind of question to its tool", () => {
    const skill = read("../skills/coordinator/SKILL.md");
    for (const tool of ["update_search", "mls_semantic_search", "market_report", "mls_recommend", "mls_knowledge"]) expect(skill).toContain(tool);
  });

  it("ships the semantic-search skill, whose description routes descriptions and keeps filters on update_search", () => {
    const skill = read("../skills/semantic-search/SKILL.md");
    expect(skill).toMatch(/^---\nname: semantic-search\ndescription: .+\n---\n/);
    const description = skill.match(/^description: (.+)$/m)![1];
    expect(description).toMatch(/style|feel/i);
    expect(description).toContain("mls_semantic_search");
    expect(description).toMatch(/filters alone.*update_search/i);
  });

  it("the semantic-search description itself carries the decline rule, since only descriptions are always in the prompt", () => {
    const description = read("../skills/semantic-search/SKILL.md").match(/^description: (.+)$/m)![1];
    expect(description).toMatch(/who lives/i);
    expect(description).toMatch(/safe/i);
    expect(description).toMatch(/religio|worship/i);
    expect(description).toMatch(/Section 8/);
    expect(description).toMatch(/decline/i);
  });

  it("the tool description and the search skill draw the same line", async () => {
    const { createTools } = await import("../index.ts");
    const { fakeDeps } = await import("./fake-deps.ts");
    const tool = createTools(fakeDeps(1), "chat").mls_semantic_search.description;
    expect(tool).toMatch(/style, feel or features/);
    expect(tool).toMatch(/filters alone.*update_search/i);
    const search = read("../skills/property-search/SKILL.md");
    expect(search.match(/^description: (.+)$/m)![1]).toMatch(/style or feel.*semantic-search/i);
    expect(search).toContain("mls_semantic_search");
    // "More" after a search by description must not page through an unranked list.
    expect(search).toMatch(/after a search by description.*not.*show_listings/is);
  });

  it("ships the recommend skill, and every search description sends \"more like …\" to mls_recommend", () => {
    const skill = read("../skills/recommend/SKILL.md");
    expect(skill).toMatch(/^---\nname: recommend\ndescription: .+\n---\n/);
    const describe = (path: string) => read(path).match(/^description: (.+)$/m)![1];
    for (const path of ["../skills/recommend/SKILL.md", "../skills/property-search/SKILL.md", "../skills/semantic-search/SKILL.md"]) {
      expect(describe(path)).toMatch(/more like.*mls_recommend/i);
    }
    const recommend = describe("../skills/recommend/SKILL.md");
    expect(recommend).toMatch(/sold for.*show_sold_comps/i);
    expect(recommend).toMatch(/priced fairly/i);
    // Only descriptions are always in the prompt, so the decline rule rides along.
    expect(recommend).toMatch(/who lives/i);
    expect(recommend).toMatch(/safe/i);
    expect(recommend).toMatch(/decline/i);
  });
});
