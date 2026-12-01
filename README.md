# PageProof

![version](https://img.shields.io/badge/version-0.1.0-8b5cf6)
![license](https://img.shields.io/badge/license-MIT-10b981)
![node](https://img.shields.io/badge/node-%3E%3D20-1e2936)
![bun](https://img.shields.io/badge/runtime-bun-f97316)

**Prove your cursor survives concurrent inserts. Most don't.**

PageProof runs pagination-correctness invariants against a live REST API — completeness walks,
stability under concurrent mutation, cursor soundness, boundary probes and total consistency.
Offset pagination **fails** under live inserts; keyset/cursor **passes**.

## Quickstart

```bash
bun install
bun run demo        # spawn fixture → full invariant battery → golden outcome
bun run dev         # server + UI on http://localhost:3102
```

CLI-only:

```bash
bun run cli -- run --config demo            # colored table (exit 1 if anything fails)
bun run cli -- run --config demo --json     # full machine-readable RunReport
bun run cli -- invariants                   # invariant catalog
```

## What it proves

| invariant         | offset (buggy)              | cursor (hardened) |
| ----------------- | --------------------------- | ----------------- |
| completeness      | ✓ PASS                      | ✓ PASS            |
| cursorSoundness   | ! WARN (PP-005 page drift)  | ✓ PASS            |
| boundaries        | ✗ FAIL (PP-007 + PP-008)    | ✓ PASS            |
| totals            | ✓ PASS                      | ✓ PASS            |
| stability         | ✗ FAIL (PP-003 duplicated)  | ✓ PASS            |

That table is the **expected demo outcome** — `npm run demo` / `pageproof demo` verifies it every run
(exit **0** when golden matches, exit **1** on mismatch).

## Finding IDs (PP-001 … PP-010)

Each finding has a stable `PP-*` id. On the **bundled demo golden path** (full battery, both
endpoints), these actually fire:

| ID | When it fires on demo |
| --- | --- |
| PP-003 | **offset** `stability` — duplicated rows under concurrent inserts |
| PP-005 | **offset** `cursorSoundness` — page-repeat drift (WARN, not FAIL) |
| PP-007 | **offset** `boundaries` — `limit=500` probe → 5xx |
| PP-008 | **offset** `boundaries` — `page=-1` returns data |

These exist in the engine but **do not emit findings** on the demo golden path (invariant still
runs; status is pass/warn without a PP id unless noted):

| ID | Invariant | Why untriggered on demo |
| --- | --- | --- |
| PP-001 | completeness | walk is duplicate-free on both endpoints |
| PP-002 | completeness | second walk finds no skips |
| PP-004 | stability | cursor reader sees every pre-existing row |
| PP-006 | cursorSoundness | cursor replay is deterministic |
| PP-009 | totals | `total` matches walked count |
| PP-010 | stability | demo config includes a writer (only fires when `writers[]` is empty → WARN) |

## Invariants

- **completeness** — a mutation-free walk visits every row exactly once (**PP-001** dupes, **PP-002** skips)
- **cursorSoundness** — same cursor ⇒ same window; offset page-repeat documents drift (**PP-005** / **PP-006**)
- **boundaries** — negative page, zero/huge limits, garbage cursors must 4xx, never 5xx (**PP-007** / **PP-008**)
- **totals** — reported `total` equals walked rows (**PP-009**)
- **stability** — reader pages while a writer inserts ×12; no dupes, no lost rows (**PP-003** / **PP-004**; **PP-010** when no writer configured)

## Prove any paginated API

The Run tab's **Target API** card has two modes: **Demo fixture** (bundled, unchanged default) and
**Custom API** — point PageProof at any paginated endpoint with base URL, path, mode (`offset` /
`cursor`), param names, default limit, unique row key, an optional writer, and optional auth
**headers** for APIs behind tokens. The endpoint must return `{ items, total, nextCursor? }`.

- API: `POST /api/run` accepts a full `config`, a `configPath`, or the `invariants`/`endpoints` filters
- CLI parity: `pageproof run --config ./your.config.json [--base-url <url>]` runs the same battery

## Pro features

- **Auth headers** — `config.headers` merged into every request the engine makes
- **Run history** — the last 8 runs with one-click reopen in Results (`GET /api/history`)
- **Report export** — `⬇ JSON` / `⬇ MD` GitHub-ready downloads (`GET /api/export?format=json|md`)
- **`--out <file>`** — write the RunReport JSON to a file from the CLI

## Docs

Full documentation, target-config guide and HTTP API reference: [`docs/DOCS.md`](docs/DOCS.md) —
also rendered in the UI's Docs tab.

## License

MIT © 2026 Anik Paul — see [LICENSE](LICENSE).
