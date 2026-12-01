# PageProof — Documentation

**Prove your cursor survives concurrent inserts. Most don't.**

PageProof runs pagination-correctness invariants against a **live REST API**: it walks your list
endpoints while a writer mutates the data, and proves — or disproves — that a client paging through
your API sees every row exactly once, gets 4xx (never 5xx) on hostile input, and reports totals that
match reality.

---

## What is PageProof?

PageProof is a standalone, open-source developer tool (MIT) with two equal front doors:

- a **CLI** (`pageproof run --config demo`) for local runs and CI gates
- a **web UI** (vanilla SPA served by the bundled server) for interactive exploration

Both drive the exact same engine, so results are identical — CLI ⇄ UI parity is a design
constraint, not an aspiration.

## The problem

Offset pagination (`?page=2&limit=10`) computes windows over a **shifting** list:

```text
t=0   reader fetches page 1: rows 1–5   (it-40 … it-36)
t=3ms writer inserts a new item at the top — every row shifts down by one
t=6ms reader fetches page 2: rows 6–10 of the NEW list = it-36 … it-32
                                          ^^^^^ already delivered!
```

The reader receives `it-36` twice. Every user of your API sees duplicated rows while data is being
inserted — the bug only reproduces under load, which is exactly when you are not looking at it.
Keyset (cursor) pagination anchors each page on the last-seen `(sortKey, id)` tuple, so inserts
above the cursor can never shift a window the client already received.

PageProof turns that folklore into an executable proof.

## Response contract

Endpoints under test must return:

```json
{ "items": [ ... ], "total": 42, "nextCursor": "…opaque token or null (cursor mode)" }
```

Cursor tokens must be URL-safe strings (the demo fixture emits
`encodeURIComponent(JSON.stringify([createdAt, id]))`). Offset endpoints walk pages until an empty
page (cap 500); cursor endpoints follow `nextCursor` until it is `null` or absent.

## Features

| Capability | CLI | UI |
| --- | --- | --- |
| Run the full invariant battery | `pageproof run --config demo` | Run tab → ▶ Run invariants |
| Filter by endpoint / invariant | `--endpoint cursor`, `--invariant stability` | endpoint + invariant checkboxes |
| Machine-readable report | `--json` (full `RunReport`) | Results tab renders the same report |
| Invariant catalog | `pageproof invariants` | Run tab descriptions |
| Replay a saved report | `pageproof report --file report.json` | Results tab |
| Fixture lifecycle | automatic spawn/kill in `run` / `demo` | fixture pill + Start/Stop |
| Docs | `docs/DOCS.md` | Docs tab (rendered from the same markdown) |

## Architecture

```text
pageproof/
├── bin/pageproof.mjs          # executable shim (tsx register → src/cli/index.ts)
├── src/
│   ├── cli/index.ts           # Commander CLI: run · invariants · report · demo
│   ├── server/index.ts        # Express API + fixture lifecycle + SPA host
│   ├── md.ts                  # escape-first markdown → HTML (docs tab)
│   ├── ui/                    # vanilla SPA (Run | Results | Docs)
│   └── engine/
│       ├── types.ts           # TargetConfig · InvariantResult · RunReport …
│       ├── runner.ts          # per-endpoint battery, timed fetch, walk helpers
│       └── invariants/        # completeness · cursorSoundness · boundaries · totals · stability
└── fixtures/demo-api/         # deliberately buggy offset API + hardened keyset API
```

Request flow:

```text
 CLI / UI ──► engine.runner.runTarget(config)
                │  for each endpoint (sequentially):
                │    reset fixture → completeness → cursorSoundness → boundaries → totals
                │    → stability LAST (it mutates the store)
                ▼
          timed fetch ──► live REST API (fixture or your real service)
                │
                ▼
          InvariantResult[] ──► RunReport ──► CLI table / UI cards / --json
```

## Quickstart

```bash
bun install
bun run demo          # spawns the fixture, runs everything, prints the golden outcome
bun run dev           # PageProof server on http://localhost:3102 (spawns fixture + boot run)
bun run dev:fixture   # (optional) run the demo fixture standalone on :3112
```

Open **http://localhost:3102** — the Run tab is pre-loaded with the bundled target; press
**Run invariants** and switch to Results.

## CLI reference

| Command | Purpose | Exit |
| --- | --- | --- |
| `pageproof run --config <path\|demo> [--endpoint n] [--invariant n…] [--json] [--base-url u]` | run the battery | 0 clean · 1 any fail · 2 usage |
| `pageproof invariants` | print the invariant catalog | 0 |
| `pageproof report --file x.json` | pretty-print a saved RunReport | 0 · 2 bad file |
| `pageproof demo` | spawn fixture → full run → golden-outcome check | 0 golden match · 1 mismatch · 2 usage |

`run` with `--config demo` auto-spawns the bundled fixture if `http://127.0.0.1:3112` is not
reachable, runs, then kills only the child it spawned.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | `{ok, name, version, uptimeSec, fixtureRunning}` |
| GET | `/api/configs` | bundled target config + invariant catalog |
| POST | `/api/run` | `{invariants?, endpoints?}` → full RunReport |
| GET | `/api/report` | last cached report (boot run or last POST /api/run) |
| GET | `/api/fixture/status` | `{running, pid, port}` |
| POST | `/api/fixture/start` | spawn the demo fixture on :3112 |
| POST | `/api/fixture/stop` | stop the fixture this server spawned |
| GET | `/api/history` | last 8 runs, newest first (`{entries: [{id, at, target, summary, report}]}`) |
| GET | `/api/export?format=json\|md` | download the last report as an attachment |
| GET | `/api/docs` | `{markdown, html}` — DOCS.md rendered by the escape-first renderer |

All responses are `Cache-Control: no-store`. The SPA host substitutes `__XT_PORT__` in
`index.html` so the UI always talks to the port it was served from.

## UI guide

- **Run tab** — target card (name, base URL, endpoint chips with mode badges, fixture pill with
  Start/Stop), **endpoint** checkboxes (subset filter; same as `--endpoint` / `POST … endpoints`),
  invariant checkboxes with one-line descriptions, violet **Run invariants** button.
- **Results tab** — summary strip (pass / fail / warn), then per-endpoint invariant cards: status
  badge (✓ PASS / ✗ FAIL / ! WARN), mono stats, evidence chips for duplicated/skipped ids, the
  writer timeline (one bar per insert, positioned at its millisecond offset, hover for details)
  and a **→ Fix:** line per finding.
- **Docs tab** — this document, rendered by `src/md.ts`.

## CLI ⇄ UI parity

| Concept | CLI | UI |
| --- | --- | --- |
| Target | `--config` (file or `demo`) | bundled config card |
| Endpoint filter | `--endpoint cursor` (repeatable in shell via multiple runs) | endpoint checkboxes (multi-select subset) |
| Invariant filter | `--invariant stability …` | checkboxes |
| Report | colored table / `--json` | summary strip + cards |
| Same engine | `src/engine/runner.ts` | `src/engine/runner.ts` |

## How it helps engineers

1. **Pre-release API audit** — point a config at your staging list endpoints and run the battery.
   Duplicated rows under concurrent inserts, `total` drift and 500s on malformed input surface in
   minutes, not in the first week after launch.
2. **CI gate for a cursor migration** — after migrating `?page=` to `?cursor=`, wire
   `pageproof run --config prod-like.json --invariant stability` into CI. Offset regressions fail
   the build with `PP-003` and the exact duplicated ids as evidence.
3. **Catching an ORM pagination bug** — ORMs love to "help" with slice math. A negative page or an
   unclamped limit that slips through (`PP-007`, `PP-008`) gets caught by the boundary probes
   before a hostile client finds it.

## Writing your own target config

```json
{
  "name": "shop-api",
  "baseUrl": "http://127.0.0.1:8080",
  "endpoints": [
    {
      "name": "orders-offset",
      "path": "/v2/orders",
      "mode": "offset",
      "pageParam": "page",
      "limitParam": "limit",
      "defaultLimit": 25,
      "uniqueKey": "orderId"
    },
    {
      "name": "orders-cursor",
      "path": "/v3/orders",
      "mode": "cursor",
      "cursorParam": "cursor",
      "limitParam": "limit",
      "defaultLimit": 25,
      "uniqueKey": "orderId"
    }
  ],
  "writers": [
    {
      "name": "insert",
      "request": { "method": "POST", "path": "/v2/orders", "body": { "sku": "pp-writer" } },
      "count": 12,
      "intervalMs": 25
    }
  ]
}
```

Run it: `pageproof run --config ./shop.config.json`. Your API must expose the reset contract
(`POST /api/test/reset`) for deterministic batteries; if the target is unreachable, PageProof
tells you instead of guessing.

## Finding IDs on the demo golden path

Stable `PP-001` … `PP-010` ids label evidence in reports. Running the **bundled demo** with the
full battery (both `offset` and `cursor` endpoints) produces findings only from this set:

| ID | Endpoint (demo) | Invariant | Golden status |
| --- | --- | --- | --- |
| PP-003 | offset | stability | fail |
| PP-005 | offset | cursorSoundness | warn |
| PP-007 | offset | boundaries | fail (with PP-008) |
| PP-008 | offset | boundaries | fail (with PP-007) |

All other PP ids are implemented and emitted when your API misbehaves, but **do not fire** on the
documented demo outcome:

| ID | Invariant | Typical trigger (not seen on demo) |
| --- | --- | --- |
| PP-001 | completeness | duplicate ids on a mutation-free walk |
| PP-002 | completeness | skipped ids between two walks |
| PP-004 | stability | pre-existing rows missing after concurrent inserts |
| PP-006 | cursorSoundness | same cursor, different rows without mutation |
| PP-009 | totals | `total` ≠ walked row count |
| PP-010 | stability | no `writers[]` entry (invariant WARN only) |

## Limitations & roadmap

- OpenAPI auto-discovery of list endpoints (manual config today)
- DELETE / UPDATE writers (adds-only writers today)
- UI-side pagination of very large reports (fine at demo scale)
- GraphQL / connection-spec targets (REST `{items,total,nextCursor}` today)

## FAQ

**Why does offset fail but cursor pass — is that rigged?** No. The fixture ships the classic
unguarded `slice()` offset implementation and a hardened keyset implementation. The invariants
only report what a real client would experience.

**Why does stability run last?** It mutates the store (a writer inserts 12 rows). Everything
before it assumes a frozen snapshot.

**Can I use it against production?** Point `baseUrl` at a read-only mirror, and make sure the
writer endpoint is safe to call — the stability invariant *will* create rows.

## Contributing

PRs welcome. Keep the parity rule: anything the CLI can express, the UI must render, and vice
versa. `bun run typecheck` and `bun run demo` must both pass before review.

## License

MIT — see `LICENSE`. Built by Anik Paul.

## Prove any paginated API from the UI

The Run tab has a **Target API** card with two modes:

- **Demo fixture** — the bundled demo API (unchanged default).
- **Custom API** — point PageProof at any paginated endpoint: base URL, path, mode
  (`offset` or `cursor`), page/cursor/limit param names, default limit and the unique row key.
  Optionally add a writer (method + path + count + interval) to test stability under concurrent
  mutation. The endpoint must return `{ items, total, nextCursor? }`.

- API: `POST /api/run` accepts a full `config` TargetConfig, or `configPath` (path to a
  `pageproof.config.json` on this machine), plus the existing `invariants`/`endpoints` subset filters. Invalid input → 400 with an actionable message.
- CLI parity: `pageproof run --config /path/to/pageproof.config.json` runs the same invariants against
  your API (add `--base-url <url>` to override the target URL at runtime).

## Pro features

### Auth headers for custom targets

Custom targets can now carry `headers` — an object of string → string merged into
**every** request the engine makes (page fetches, resets, writer inserts), so paginated
APIs behind tokens can be proved:

```json
{
  "name": "my-api",
  "baseUrl": "https://api.example.com",
  "headers": { "Authorization": "Bearer <token>", "X-Tenant": "acme" },
  "endpoints": [ … ]
}
```

- UI: **Custom API** form has a *Headers (JSON, optional)* field (validated client-side).
- Server: `POST /api/run` accepts `config.headers` (400 with an actionable message when malformed).
- CLI: any `pageproof.config.json` with a `headers` object works as-is — same engine.

### Run history

Every run — boot demo, custom target, or invariant subset — is recorded in an in-memory
ring buffer (last 8). The Run tab's **Recent runs** card lists them (target, time,
pass/fail summary); clicking an entry reopens that report in the Results tab.

- API: `GET /api/history` → `{ entries: [{ id, at, target, summary, report }] }` (newest first).

### Report export

Download the current report from the Results tab:

- `⬇ JSON` → `pageproof-report.json` (full machine-readable RunReport).
- `⬇ MD` → `pageproof-report.md` (GitHub-ready Markdown: summary, per-endpoint findings).
- API: `GET /api/export?format=json` or `GET /api/export?format=md`
  (served with `Content-Disposition: attachment`).

### CLI addition

```bash
pageproof run --config demo --out report.json   # write the RunReport JSON to a file
```
