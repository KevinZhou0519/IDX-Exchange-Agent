# IDX-Exchange Agent

A multi-agent real estate assistant built on [OpenClaw](https://github.com/openclaw/openclaw)
during the IDX Exchange AI Agentic Engineer internship. Users ask questions over
WhatsApp; the agent answers from California MLS data: active listings
(`rets_property`) and sold comps (`california_sold`) in MySQL.

## Progress

| Week | Focus | Status |
|---|---|---|
| 0 | Environment setup: OpenClaw, MySQL import, WhatsApp | Done |
| 1 | OpenClaw architecture fundamentals | Done |
| 2 | Natural-language property search | Done |
| 3 | MySQL integration (parameterized queries, pagination) | Done |
| 4 | Multi-turn conversational search | Done |
| 5 | Market statistics from sold comps | Done |
| 6 | Embeddings and semantic search | Done |
| 7 | Recommendation engine | Done |
| 8 | RAG over MLS field definitions | Done |
| 9 | Multi-agent orchestration (coordinator) | Done |
| 10 | WhatsApp communication layer | Done |
| 11 | Email agents with approval guardrails | Done |
| 12 | Capstone demo | Ready |

## Architecture

![Architecture: You on WhatsApp, the OpenClaw gateway, the main agent (Gemini), seven tools, and where the facts come from](docs/architecture.png)

<details>
<summary>Detailed diagram with tool names</summary>

```mermaid
flowchart LR
  user([User on WhatsApp]) <--> gw[OpenClaw gateway<br/>WhatsApp channel, allowlist,<br/>sessions, 👀 reaction]
  gw <--> agent[Main agent: Gemini<br/>coordinator skill<br/>picks tools per message]

  subgraph plugin[idx-agent plugin: 10 tools + 7 skills]
    direction TB
    search[update_search<br/>show_listings<br/>show_sold_comps]
    market[market_report]
    semantic[mls_semantic_search]
    rec[mls_recommend<br/>+ price check]
    details[listing_details]
    know[mls_knowledge]
    email[draft_email<br/>send_approved_email]
  end

  agent --> search & market & semantic & rec & details & know & email

  subgraph data[Local data]
    direction TB
    mysql[(MySQL idx_exchange<br/>rets_property: for sale<br/>california_sold: sold)]
    state[(SQLite: saved searches,<br/>shown cards, listing and<br/>document vectors)]
    docs[(Reference pieces:<br/>Primer, Trestle fields,<br/>schema, market summaries)]
  end

  search --> mysql
  market --> mysql
  semantic --> mysql
  semantic --> state
  rec --> mysql
  rec --> state
  details --> mysql
  know --> docs
  know --> state
  search --> state
  email --> mysql

  semantic -. embeds the wish .-> gemini[[Gemini embeddings API]]
  know -. embeds the question .-> gemini
  email -- only after the user's yes,<br/>only to the owner --> gmail[[Gmail SMTP<br/>or local outbox]]
```

</details>

One main agent (Gemini) picks the tools each message needs; the tools do every
lookup and calculation in code against read-only MySQL, and the model only words
the answer from what they return.

## How it works (short version)

```text
WhatsApp → OpenClaw Gateway → agent (Gemini) → update_search
   → checks the message's filters against the data → updates this chat's saved search
   → counts matches in MySQL → show cards (≤ 20) / ask one question with real counts / suggest what to relax
   → reply over WhatsApp;  "more" → show_listings · "what did similar homes sell for?" → show_sold_comps

"How's the market in Irvine?" → market_report → the same 3 read-only queries every time
   → report computed in code (medians, by type / ZIP / month, April→August change, supply)
   → the market-stats skill picks the numbers that answer the question and explains them;
     who-lives-there, safety, personal and system questions are declined

"A charming craftsman with original woodwork in Pasadena" → mls_semantic_search
   → saves the filters (Pasadena) like update_search → embeds "charming craftsman
     with original woodwork" (Gemini) → ranks the homes inside the filters by how
     close their descriptions are, in memory → merges in keyword hits from the same
     nearest 50 → drops near-copies → 5 cards, each with a "Why it matched" line
     under its address, copied in code from the description sentence that names
     the wish (never one about schools, families or safety); nothing close
     enough → says so

"More like the second one" (or an MLS number, or an address) → mls_recommend
   → the listing the user saw as card 2 in this chat → every active home of the
     same type, scored in code: price, beds, same place (same ZIP in big cities),
     size, and how alike the descriptions read (the stored vectors, no API call)
   → 5 matches, each with "Similar because: …" → a price check: asking $/sq ft
     against similar homes sold within 1–3 miles (or the city), never called
     a good or bad deal; Advantages / Disadvantages against those same sold
     homes (pool, view, age, lot, HOA, by fixed rules; an empty side is left out)

"Tell me more about the second one" → listing_details
   → the same listing lookup as mls_recommend → price, beds, baths, size, lot,
     home type, stories, garage, pool, view, fireplace, HOA, a longer description
   → offers a price check or homes like it

"What does DOM mean?" / "What columns are in california_sold?" → mls_knowledge
   → the 4 best pieces of the reference documents (Data Analyst Primer, Trestle
     field definitions, the handbook's field table, the table schemas, dated
     market summaries): an exact field or table name first, else keywords and
     vectors together → answered from those pieces only (no source line);
     not covered → "Sorry, I don't have information on …" plus what it can do;
     a column no document defines is said to be undefined, never guessed;
     "what's the DOM in Irvine?" still goes to market_report

"3 bed condos in Irvine under $1.2M, and how fast are homes selling there?"
   → the coordinator skill: the main agent calls every tool the parts need in
     one turn (here update_search and market_report; no sub-agents)
   → one reply: an "In short:" line, then each part in the order asked
   → a part it can't do (the weather, booking tours, its own SQL) gets one line,
     always with what it can do instead

"Email me a weekly market report for Irvine" → draft_email
   → builds the email (weekly market report, listing alert for the saved
     search, one listing's summary, or homes like one listing) and saves it as
     "pending_approval"; the reply shows it and asks "Send it?"; nothing is sent
   → the user's next message "yes" → send_approved_email: sends only a draft
     made in an earlier run, only on a plain yes, once, only to the owner's own
     address (the tools take no address), at most one page of homes;
     Gmail when EMAIL_USER / EMAIL_PASSWORD are set, else a local outbox folder

On WhatsApp, every card reads the same way:

   **2. 12 Example Lane, Sampleton 90000**
      Price: $1,350,000
      Basics: 3 bd · 2 ba · 1,200 sq ft
      Details: Built 1979 · Pool · No HOA
      Listing: 12 days on market · 30 photos · MLS `123456789`
      Description: "Single-story home on a large lot…"

(the indent is no-break spaces, which WhatsApp keeps; the MLS number is in
backticks so WhatsApp doesn't turn it into a phone link; replies use bold
labels, never # headings or tables)
```

## Running it locally

Prerequisites: Node 24.16+, pnpm (via corepack), MySQL 8.4, Python 3.12.

1. Build OpenClaw from source (it is a pnpm workspace; `npm install` does not work):
   ```bash
   git clone https://github.com/openclaw/openclaw.git
   cd openclaw
   corepack pnpm install
   OPENCLAW_RUN_NODE_SKIP_DTS_BUILD=1 corepack pnpm build
   corepack pnpm openclaw onboard
   ```
2. Import the MLS dumps (provided by the program, not included in this repo):
   ```bash
   mysql -u root -e "CREATE DATABASE idx_exchange CHARACTER SET utf8mb4;"
   mysql -u root idx_exchange < rets_property.sql
   mysql -u root idx_exchange < california_sold.sql
   ```
3. Create the agent's read-only database user and the sold-comps index (run once):
   ```bash
   corepack pnpm setup:db
   ```
4. Copy `.env.example` to `.env` and fill in your keys. The gateway reads
   `~/.openclaw/.env`, so put `GEMINI_API_KEY` there too (search by
   description needs it to embed each request). For email, add `EMAIL_USER`
   (your Gmail address) and `EMAIL_PASSWORD` (a Gmail
   [app password](https://myaccount.google.com/apppasswords), not your account
   password); without them, approved emails go to
   `~/.openclaw/idx-agent/outbox/` instead.
5. Build the listing vectors (Week 6; about 11 minutes and $3 for every active
   listing; re-runs only embed new or changed listings). Add `--dry-run` first
   to see the count and cost without sending anything:
   ```bash
   GEMINI_API_KEY=... corepack pnpm embed
   ```
   They are stored in `~/.openclaw/idx-agent/embeddings.sqlite`, never in the repo.
   For knowledge questions (Week 8), build the document pieces from the PDFs the
   program provides (not in this repo), then embed them (about $0.01; the
   handbook's pieces are never sent):
   ```bash
   corepack pnpm knowledge --primer <primer.pdf> --trestle <trestle.pdf> --handbook <handbook.pdf>
   GEMINI_API_KEY=... corepack pnpm embed:knowledge
   ```
   The pieces go to `~/.openclaw/idx-agent/knowledge/chunks.json`.
6. Start the Gateway and open the dashboard:
   ```bash
   corepack pnpm openclaw gateway
   corepack pnpm openclaw dashboard
   ```
7. Link WhatsApp: `corepack pnpm openclaw channels login --channel whatsapp`
8. Limit the agent to this project's tools and skills. In
   `~/.openclaw/openclaw.json` (keep a copy first), set:
   ```json5
   {
     tools: {
       profile: "minimal",
       alsoAllow: ["update_search", "show_listings", "show_sold_comps", "market_report",
                   "mls_semantic_search", "mls_recommend", "listing_details", "mls_knowledge",
                   "draft_email", "send_approved_email"],
       exec: { security: "deny", ask: "always" },
       elevated: { enabled: false },
     },
     agents: { entries: { main: { skills: ["property-search", "semantic-search",
       "market-stats", "recommend", "knowledge", "coordinator", "email"] } } },
   }
   ```
   Then check it with `corepack pnpm openclaw config validate`. With OpenClaw's
   default `full` profile the agent also has web, shell and file tools and
   OpenClaw's bundled skills (it answered weather questions from the web).
   Leave Code Mode at its default: the skills are read through it.

## Data

The MLS data is licensed CRMLS data supplied by IDX Exchange. It is **not** in
this repository and must never be committed. `.gitignore` excludes `*.sql`
dumps and the `data/` folder.

Which columns the agent reads, what each one holds and the quirks found
while building it: [docs/schema-annotations.md](docs/schema-annotations.md).

## Repository layout

```text
packages/
  core/                    pure logic, no OpenClaw: filter format and checks, dataset
                           matching, SQL builders, property cards, narrowing planner,
                           saved searches (SQLite), the search service, market reports,
                           listing text for embeddings, the Gemini embedder, the
                           vector store, the search by description, and
                           recommendations with the price check, and the
                           document pieces, their search and the knowledge answer,
                           listing details, and email drafts with the approval check
  openclaw-plugin/         OpenClaw adapter: update_search, show_listings,
                           show_sold_comps, market_report, mls_semantic_search,
                           mls_recommend, listing_details, mls_knowledge, draft_email
                           and send_approved_email tools + the email skill and the
                           property-search, market-stats, semantic-search,
                           recommend, knowledge and coordinator skills
fixtures/
  queries.json             single-message test queries (simulated and real-agent)
  conversations.json       scripted multi-turn conversations for the real agent
  market-conversations.json  market and sensitive-question conversations for the real agent
  semantic-queries.json    descriptions for tuning the search by description
  semantic-conversations.json  search-by-description conversations for the real agent
  recommend-conversations.json  "more like this one" conversations for the real agent
                           (listing placeholders such as {{card2.mls}} are filled at run time)
  knowledge-questions.json labelled questions and the pieces that answer them (retrieval check)
  knowledge-conversations.json  knowledge-question conversations for the real agent
  orchestration-conversations.json  messages that need several tools, or ask for
                           things the agent can't do, for the real agent
  email-conversations.json  draft-then-approve email conversations for the real agent
scripts/
  setup-db.ts              read-only MySQL user + sold-comps index
  build-vocab.ts           export cities and property types from MySQL (local only)
  build-plugin.ts          build the self-contained folder OpenClaw installs
  build-embeddings.ts      embed every active listing into the local vector store
  semantic-experiment.ts   compare ranking settings on the labelled test set (local only)
  semantic-review.ts       write a few searches by description for a person to judge
  recommend-review.ts      write 10 listings' recommendations and price checks for a person to judge
  build-knowledge.ts       turn the reference PDFs, the schema and market summaries into pieces (local only)
  embed-knowledge.ts       embed the pieces (never the handbook's) into the local vector store
  knowledge-experiment.ts  compare search settings on the labelled questions (local only)
  link-openclaw.sh         link the local OpenClaw SDK for tests
  eval-llm.ts              score the real agent on single messages
  eval-conversation.ts     score the real agent on whole conversations
  lib/                     eval helpers (reply text, subset match, number grounding,
                           why-it-matched quote checks, WhatsApp card and
                           heading checks, card placeholders,
                           expected tools and section order for mixed messages)
.env.example               environment variables the agent needs
```

## Development

Requires Node 24.16+ and an OpenClaw checkout at `~/Developer/openclaw`
(override with `OPENCLAW_DIR`).

| Command | What it does |
|---|---|
| `corepack pnpm install` | Install dependencies and link the OpenClaw SDK |
| `corepack pnpm test` | Unit tests (no database, no model calls) |
| `corepack pnpm test:db` | Database tests against the local MySQL as the read-only user (skipped when MySQL is down) |
| `corepack pnpm setup:db` | Create the read-only `idx_user` and the sold-comps index (idempotent) |
| `corepack pnpm typecheck` | TypeScript check |
| `corepack pnpm vocab` | Export the dataset vocabulary from MySQL into `packages/core/data/` (gitignored) |
| `corepack pnpm build:plugin` | Build `packages/openclaw-plugin/dist`; restart the gateway afterwards |
| `corepack pnpm eval` | Score the real agent on every single-message test query (gateway stopped, lid open) |
| `corepack pnpm eval:chat` | Score the real agent on scripted multi-turn conversations (gateway stopped, lid open) |
| `corepack pnpm eval:market` | Same, for market questions: also checks declines, the advice disclaimer and that every number comes from the data |
| `corepack pnpm embed` | Embed new or changed listings into `~/.openclaw/idx-agent/embeddings.sqlite` (needs `GEMINI_API_KEY`; `--dry-run` shows the cost first) |
| `corepack pnpm eval:semantic` | Same, for search by description: also checks results stay inside the filters, quotes come from the listing, and sensitive parts are declined |
| `corepack pnpm eval:recommend` | Same, for "more like this one": also checks every match is the same type, never the listing itself or a relisting of it, and that price-check numbers come from the data |
| `corepack pnpm knowledge` | Build the document pieces from the reference PDFs, the schema and market summaries into `~/.openclaw/idx-agent/knowledge/chunks.json` |
| `corepack pnpm embed:knowledge` | Embed new or changed pieces, never the handbook's (needs `GEMINI_API_KEY`; `--dry-run` shows the count first) |
| `corepack pnpm eval:knowledge` | Same, for knowledge questions: also checks the right pieces were found, no source line is given, undefined columns are said to be undefined, numbers go to `market_report`, and questions about the agent itself are declined |
| `corepack pnpm eval:coordinator` | Same, for messages that need several tools: also checks every expected tool was called, the "In short:" line comes first and the parts follow the user's order, and things it can't do are declined; prints the median and longest time for those turns |
| `corepack pnpm eval:email` | Same, for email: a draft is shown with "Send it?", only a later "yes" sends, a "no" or "just send it" never sends in that turn, and other recipients are refused |

Install the plugin once (from the OpenClaw checkout):

```bash
corepack pnpm openclaw plugins install --link "<repo>/packages/openclaw-plugin/dist"
```

When a build adds a new tool, OpenClaw asks for capability consent again
before it loads the plugin:

```bash
corepack pnpm openclaw plugins enable idx-agent --accept-capabilities
```
