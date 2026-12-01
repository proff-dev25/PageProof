/**
 * Invariant: cursorSoundness — cursors must be deterministic; offset pages are
 * documented as mutation-unstable via the page-repeat probe.
 */
import type { FetchOutcome, Finding, InvariantResult, ListResponse, RunContext } from "../types.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function idsOf(items: Record<string, unknown>[], key: string): string[] {
  return items.map((it) => String(it[key]));
}

export async function runCursorSoundness(ctx: RunContext): Promise<InvariantResult> {
  const t0 = performance.now();
  const findings: Finding[] = [];
  const limit = ctx.endpoint.defaultLimit;

  await ctx.reset();

  let requests = 0;
  let items = 0;
  let writerRequests = 0;

  if (ctx.endpoint.mode === "offset") {
    // Page-repeat probe: fetch page 2 twice, 150ms apart, one insert in between.
    const probeT0 = performance.now();
    const a: FetchOutcome<ListResponse> = (await ctx.page({ page: 2, limit })).outcome;
    requests += 1;
    const idsA = idsOf(a.body?.items ?? [], ctx.endpoint.uniqueKey);
    items += idsA.length;

    if (ctx.writer) {
      await ctx.insertOne(); // exactly one insert between the two fetches
      writerRequests += 1;
    }
    const elapsed = performance.now() - probeT0;
    await sleep(Math.max(0, 150 - elapsed));

    const b: FetchOutcome<ListResponse> = (await ctx.page({ page: 2, limit })).outcome;
    requests += 1;
    const idsB = idsOf(b.body?.items ?? [], ctx.endpoint.uniqueKey);
    items += idsB.length;

    if (JSON.stringify(idsA) !== JSON.stringify(idsB)) {
      findings.push({
        id: "PP-005",
        severity: "info",
        title: "Offset pages are not mutation-stable",
        detail:
          `Page 2 of ${ctx.endpoint.path} returned different rows when fetched twice 150ms apart with a single ` +
          `insert in between (first: [${idsA.join(", ")}] → second: [${idsB.join(", ")}]). Offset pagination drifts ` +
          `under live writes: rows shift into windows the client already received, so users see duplicated rows while paging.`,
        evidence: { firstFetch: idsA, secondFetch: idsB, writerRequests },
        fix: "Serve this list with keyset/cursor pagination — an opaque cursor anchored on a stable, unique tuple (e.g. (createdAt, id)) — so inserts above the cursor cannot shift already-delivered windows.",
      });
    }

    const durationMs = Math.round(performance.now() - t0);
    return {
      invariant: "cursorSoundness",
      endpoint: ctx.endpoint.name,
      status: findings.length > 0 ? "warn" : "pass",
      findings,
      stats: { requests, items, durationMs, writerRequests, probe: "page-repeat" },
    };
  }

  // Cursor mode: replay the exact same cursor twice, no mutation in between.
  const first = await ctx.page({ limit });
  requests += 1;
  const cursor = first.outcome.body?.nextCursor ?? null;

  if (!cursor) {
    return {
      invariant: "cursorSoundness",
      endpoint: ctx.endpoint.name,
      status: "pass",
      findings: [],
      stats: {
        requests,
        items: 0,
        durationMs: Math.round(performance.now() - t0),
        cursorUsed: "none (single-page list)",
      },
    };
  }

  const r1 = await ctx.page({ cursor, limit });
  requests += 1;
  const r2 = await ctx.page({ cursor, limit });
  requests += 1;
  const seq1 = idsOf(r1.items, ctx.endpoint.uniqueKey);
  const seq2 = idsOf(r2.items, ctx.endpoint.uniqueKey);
  items = seq1.length + seq2.length;

  if (JSON.stringify(seq1) !== JSON.stringify(seq2)) {
    findings.push({
      id: "PP-006",
      severity: "high",
      title: "Cursor is not deterministic",
      detail:
        `Replaying the same cursor against ${ctx.endpoint.path} returned a different id sequence with no mutation ` +
        `in between (first: [${seq1.join(", ")}] → second: [${seq2.join(", ")}]). Cursors must be replay-safe: ` +
        `the same token must always decode to the same window.`,
      evidence: { firstPass: seq1, secondPass: seq2, cursorUsed: String(cursor) },
      fix: "Make the keyset predicate deterministic — ORDER BY a unique tuple (e.g. createdAt DESC, id DESC) and encode that exact tuple in the cursor; never rely on unstable engine row order.",
    });
  }

  return {
    invariant: "cursorSoundness",
    endpoint: ctx.endpoint.name,
    status: findings.length > 0 ? "fail" : "pass",
    findings,
    stats: { requests, items, durationMs: Math.round(performance.now() - t0), cursorUsed: String(cursor) },
  };
}
