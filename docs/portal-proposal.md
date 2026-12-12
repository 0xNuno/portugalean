# Portal proposal: use cases and architecture

A proposal from N, December 2026, for a public reading layer on top of portugalean. The
`portal/` code in the same pull request is the v1 described here. It changes nothing in the
pipeline, and everything in this document is for Luis to accept, change or drop.

## Summary

portugalean becomes a free public reading site for Portuguese law: every article of the nine
codes on its own page, every cross-reference a link to the exact número or alínea it cites,
and broken references shown for lawyers to confirm. It runs on the existing pipeline and stays
Luis's project.

It serves lawyers, law students, drafters and anyone who reads a contract. The core is
deterministic and costs almost nothing to run. The only paid part, plain-language questions,
is optional and capped, and documents people check never leave their browser.

Scope of v1: 9 codes, 6,065 articles, 12,812 extracted references (9,406 linked),
consolidated text from DRE as of 10 Dec 2026.

## Use cases

The asset is the linked map under the findings: stable ids, status, amendment history and
every cross-reference resolved. DRE links none of its citations and documents no API. The
findings alone are a weaker pitch: practitioners read past most stale references, about
40–50% of the candidates checked across the full corpus were false alarms, and no lawyer has
read them yet.

| # | Use case | For | In v1 |
| --- | --- | --- | --- |
| 1 | **Clickable law.** Every cross-reference links to the exact número or alínea, with a preview of the cited text and its status. | lawyers, students | Built: article pages |
| 2 | **Cited by / impact.** Everything that depends on an article, before and after it is amended. | lawyers, drafters | Built for the nine codes |
| 3 | **Document check.** A contract, template or opinion: which citations are repealed, missing or changed since its date. Firm templates go stale; this is the most useful one day to day. | firms, in-house teams | Built, runs in the browser |
| 4 | **Grounded legal AI.** Every citation in an AI answer checked: does it exist, is it in force, when was it last worded. Models invent article numbers; this is the trust layer Portuguese legal AI lacks. | anyone with an assistant, legal tech | Built: MCP (free) and an optional question box |
| 5 | **Lawyer review of findings.** Concordo / Discordo style readings, credited by name. Readings are what the findings lack most. | lawyers | Built: prefilled issue form |
| 6 | **Alerts.** Watch provisions and the chain they cite; a notice when any of it changes (`ptlaw diff` already compares snapshots). Tax and compliance change with every budget. | tax, compliance | Not built: needs the daily refresh |
| 7 | **Drafting check.** Before an amendment is published, what it breaks (DL 87/2024 renumbering the CPC is the example). Many false alarms are errors in the consolidated text, so it doubles as QA for INCM. | legislative drafters, INCM | Not built |

Lean stays in the background on the site: a "verificado" mark with a one-line explanation.
For a lawyer it is a guarantee about the data, not a feature.

## Principles

A feature that breaks one of these does not ship.

1. **Open by default.** Code under MIT, data published as files, every claim traceable to the
   database and the acts as published.
2. **Deterministic core.** Links, statuses, search and document checks come from the parser
   and resolver. No language model touches the data or the pages.
3. **Documents stay with their owner.** The document check runs in the browser. Nothing a
   visitor pastes or uploads is sent anywhere or stored.
4. **No harvesting.** No document, question or identifier is collected for any other purpose.
   Any data contribution is opt-in, shown before sending, and published openly.
5. **Models are optional, pluggable and capped.** People can bring their own assistant at no
   cost to the project. The hosted question box has a per-visitor quota and a daily budget.
6. **Numbers come from data.** No figure on a page is typed by hand.
7. **The owner approves.** Work arrives as pull requests; nothing is published or announced
   without Luis's approval.

## Architecture

Everything a visitor reads is a static file built from the database. The only part that calls
a language model is the optional `/ask` endpoint, and it reads the same published files.

```mermaid
flowchart LR
  DRE[(DRE)] --> P["Pipeline<br/>ptlaw/"]
  P --> DB[("build/ptlaw.sqlite")]
  DB --> L["Lean check<br/>verification/"]
  L -.->|"gate, proposed"| G
  DB --> G["Portal generator<br/>portal/build.py"]
  REP["reports/ and readings"] --> G
  G --> SITE["Static site /lei/<br/>pages + JSON data"]
  SITE --> BR["Visitor's browser<br/>search, document check, masking"]
  SITE --> SVC["Service<br/>portal/worker"]
  SVC -. optional .-> LLM[["Model API"]]
  AST["Lawyer's own assistant"] -- MCP --> SVC
  DB --> LOC["Local MCP server<br/>portal/mcp_server.py"]
```

| Component | Does | Input → output | Where | Runs on |
| --- | --- | --- | --- | --- |
| Pipeline | Fetches text, gives every unit a stable id, extracts and resolves references | DRE → `build/ptlaw.sqlite` | `ptlaw/` | CI |
| Lean check | Proves the dataset internally consistent | database → theorems | `verification/` | CI |
| Portal generator | One static page per article, contents pages, search index, data files | database + reports → `build/site/lei` | `portal/build.py` | CI, about 5 s |
| Browser features | Search, citation previews, document check, masking, review form | static JSON → the page | `portal/assets/*.js` | visitor's browser |
| Service | Remote MCP endpoint (free) and the optional question box | static JSON + a model API → answers | `portal/worker/` | Cloudflare Worker |
| Local MCP server | The same three tools offline | database → stdio | `portal/mcp_server.py` | user's computer |

Both MCP servers expose the same three tools: `search_law`, `get_article`, `check_citation`.

### Questions

A lawyer can add the `/mcp` address to Claude or any MCP client; their assistant reads the law
through the three tools and the project pays nothing. The question box is optional:

```mermaid
sequenceDiagram
  participant R as Reader
  participant B as Browser
  participant S as Service /ask
  participant D as Ledger
  participant M as Model
  R->>B: question
  B->>B: mask personal data, show the result, reader confirms
  B->>S: masked question
  S->>D: reserve the most it may cost (quota, daily budget)
  S->>M: tool loop over the published data
  M-->>S: answer, each provision cited as [[code/article]]
  S->>D: charge the real cost
  S->>S: look up every citation in the data
  S-->>B: answer + checked citations
  B->>R: names restored, citations linked, invented ones struck out
```

The model only sees placeholders, and an invented article never reaches the reader as a link.
The ledger is one Durable Object, so quotas and the budget cannot be passed by concurrent
requests; a failed answer is charged but does not count against the visitor.

### Personal data

Personal data is found and replaced in the browser, shown to the reader before anything is
sent, and nothing goes out while an original value is still in the text. The reader can hide
more names or leave a value visible. No model is involved.

| Data | How it is found |
| --- | --- |
| NIF, NIPC, IBAN | Patterns with check digits (mod 11, mod 97) |
| NISS, NIB, BI, Cartão de Cidadão | Patterns, with or without a label |
| E-mail, phones, postal codes, plates, case numbers | Patterns |
| Addresses | Street words + name or date + number |
| Company names | Lda., S.A., Unipessoal, SGPS |
| Person names | A list of common first names, role words (cliente, senhorio, Sr., Dra.), runs of capitalised words that are not law, institutions or places; names the reader lists |

Jev, TypeSafe's hosted classification model, is cheap, but asking it whether a word is a name
means sending the word. So it is kept off the question path; it fits a later server-side
step for templates people choose to publish, after a data-processing agreement.
`jev-secrets` (MIT) cannot run in a browser as packaged and has no Portuguese identifiers, so
the portal adopts its design instead: listed names, consistent placeholders, a leak check.
Next, under evaluation: a small in-browser classifier (an ONNX model of about 7–11 MB) for
names the rules miss, adopted only if it beats the rules on Portuguese legal text.

## Trust, privacy and legal

| Topic | Position | How |
| --- | --- | --- |
| Documents | Never uploaded or stored | Parsing and checking run in the browser; there is no upload endpoint |
| Questions | Sent only masked | Masking before `fetch`; the reader sees what is sent |
| Logs | No question text, no addresses | Quotas count a keyed hash of address + day; counters deleted daily |
| Professional secrecy | Usable without exposing clients | Masking, a visible warning, and the MCP route for sensitive work |
| Model provider | EU-hosted in production | Set by configuration; Mistral is the EU option, DeepSeek the cheapest |
| GDPR | Privacy notice and DPA first | The question box stays off until then |
| Source text | Consolidated text has no legal value | Notice on every page, link to the Diário da República |
| Licence | DRE states none; Luis has permission | Written agreement with INCM before any scale-up |
| AI readings | Labelled as AI, never counted as a lawyer's | Same rule as the repository |

## Data refresh (proposed, not built)

Today the site is rebuilt from the committed snapshot on every push. Production needs a daily
run, one scheduled workflow:

1. **Fetch** the nine codes from DRE, one request per second, failing loudly if DRE changes.
2. **Normalize and resolve** (`make normalize references`).
3. **Verify** with Lean. A failed proof stops the deploy; yesterday's site stays up.
4. **Diff** against the previous day (`ptlaw diff`): feeds a "changed today" page and alerts.
5. **Build and deploy** the portal.
6. **Commit** the snapshot weekly, by pull request.

The service needs no redeploy: it reads the published data files.

## Hosting and costs

Without the question box the site costs nothing beyond a domain. With it, the ceiling is set
by `DAILY_BUDGET_USD`: at $5 a day, about $150 a month at most.

| Item | Option | Cost | Note |
| --- | --- | --- | --- |
| Static site | GitHub Pages | $0 | Already deploys on every push |
| Service | Cloudflare Workers Free | $0 | 100,000 requests a day; SQLite Durable Objects included ([Cloudflare](https://developers.cloudflare.com/durable-objects/platform/pricing/)); 10 ms CPU per request may be tight when the index loads |
| Service | Cloudflare Workers Paid | $5 a month minimum | Above the free limits |
| Model | DeepSeek, peak price | about $0.004 a question | $0.3 in, $1.2 out per million tokens ([DeepSeek](https://api-docs.deepseek.com/quick_start/pricing)) |

At 2,000 people asking 10 questions each, the model costs about $80. MCP use and everything
else cost nothing per visit.

## Governance (proposed)

| Role | Who | Does |
| --- | --- | --- |
| Owner and maintainer | Luis Freitas | Merges code and readings, approves releases, holds the DRE permission |
| Product and partnerships | N | Site, hosting, outreach to lawyers, law faculties and INCM |
| Reviewers | Lawyers, named | Confirm or reject findings; credited on the finding |
| Contributors | Anyone | Code, resolver rules, AI readings labelled as AI |
| Funders | Open | Hosting and model credit; named on the site, no say on findings |

## Roadmap

Each gate is a condition, not a date.

| Phase | Gate | Contents |
| --- | --- | --- |
| v1 · Launch | Luis approves | Portal live for the nine codes; daily refresh; free MCP endpoint; lawyers read the 33 findings; name and domain agreed |
| v2 · Contribute | Privacy notice and DPA | Question box on an EU model; opt-in template library; count-only citation stats; review without GitHub; "changed today" page |
| v3 · Grow | INCM agreement | E-mail alerts; all 6,068 consolidated acts; law as on a past date; faculties, Ordem dos Advogados, INCM; public API for legal tech |

## Risks

| Risk | Effect | Mitigation |
| --- | --- | --- |
| DRE changes its endpoints | Refresh stops | Fails loudly; yesterday's site stays up |
| INCM objects to redistribution | Site must change or come down | Written agreement before launch |
| False alarms in findings | Lawyers stop trusting the red marks | Show only reviewed findings; lawyer readings first |
| Model states the law wrongly | A reader acts on a bad answer | Citations checked, answers limited to what the articles say, notice on every answer |
| Masking misses personal data | Client data reaches the provider | Reader reviews before sending, EU provider, MCP route |
| Abuse of the question box | Budget spent early | Per-visitor quota, daily cap, off by configuration |
| Stale data | Repealed law shown as in force | Daily refresh, as-of date on every page |

## Open questions for Luis

- Is the public site under your name, a project name, or a neutral domain?
- Should the portal replace the current home page or sit beside it at `/lei/`? (The home page
  does not link to `/lei/` yet.)
- Is the DRE permission in writing, and may it cover a public site at scale?
- Question box at launch, or only the free MCP route?
- Are the roles above right?

## Trying it

```
make import references portal            # a few seconds, no network
python3 -m http.server -d build/site 8000 # then http://127.0.0.1:8000/lei/
python3 -m unittest tests.test_portal
node --test portal/worker/worker.test.mjs
MOCK_MODEL=1 node portal/worker/dev.mjs  # the question box with a scripted model
```

Two independent test passes went through every page and every feature before this pull
request; what they found is fixed and covered by tests. Details in `portal/README.md`.
