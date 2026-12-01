/**
 * Invariant: stability — a reader pages through the list WHILE a writer inserts
 * concurrently. Offset pagination drifts (duplicated rows); keyset/cursor holds.
 * Runs LAST in the battery because it mutates the target.
 */
import type { Finding, InvariantResult, RequestStat, RunContext, WriterSpec } from "../types.js";

/** Let the first writer inserts land before the reader starts paging. */
const READER_START_DELAY_MS = 60;
/** Realistic client think-time between page fetches (keeps the walk overlapping the writer). */
const PAGE_PACE_MS = 5;
/** Stability walk page cap (bigger than the completeness cap would ever need here). */
const CAP = 200;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface WriterRun {
  promise: Promise<void>;
  state: { count: number };
  statuses: number[];
  timeline: RequestStat[];
}

function startWriter(ctx: RunContext, writer: WriterSpec): WriterRun {
  const state = { count: 0 };
  const statuses: number[] = [];
  const timeline: RequestStat[] = [];
  const t0 = Date.now();
  const promise = (async () => {
    for (let i = 0; i < writer.count; i++) {
      const r = await ctx.insertOne();
      if (r) {
        state.count += 1;
        statuses.push(r.status);
        timeline.push({
          url: writer.request.path,
          status: r.status,
          ms: Math.round(r.ms),
          itemCount: 0,
          ts: Date.now() - t0,
        });
      }
      if (i < writer.count - 1) await sleep(writer.intervalMs);
    }
  })();
  return { promise, state, statuses, timeline };
}

/** Reader walk paced like a real client: page after page until an empty page (or cap). */
async function pacedWalk(ctx: RunContext): Promise<{ keys: (string | number)[]; requests: RequestStat[] }> {
  const keys: (string | number)[] = [];
  const requests: RequestStat[] = [];
  const limit = ctx.endpoint.defaultLimit;

  if (ctx.endpoint.mode === "offset") {
    for (let page = 1; page <= CAP; page++) {
      const { outcome, items } = await ctx.page({ page, limit });
      requests.push({ url: `${ctx.endpoint.path}?page=${page}&limit=${limit}`, status: outcome.status, ms: Math.round(outcome.ms), itemCount: items.length });
      if (!outcome.ok || items.length === 0) break;
      for (const it of items) keys.push(String(it[ctx.endpoint.uniqueKey]));
      await sleep(PAGE_PACE_MS);
    }
  } else {
    let cursor: string | null = null;
    for (let i = 0; i < CAP; i++) {
      const { outcome, items } = await ctx.page({ cursor, limit });
      requests.push({ url: `${ctx.endpoint.path}?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`, status: outcome.status, ms: Math.round(outcome.ms), itemCount: items.length });
      if (!outcome.ok || items.length === 0) break;
      for (const it of items) keys.push(String(it[ctx.endpoint.uniqueKey]));
      cursor = outcome.body?.nextCursor ?? null;
      if (!cursor) break;
      await sleep(PAGE_PACE_MS);
    }
  }
  return { keys, requests };
}

export async function runStability(ctx: RunContext): Promise<InvariantResult> {
  const t0 = performance.now();
  const findings: Finding[] = [];

  if (!ctx.writer) {
    return {
      invariant: "stability",
      endpoint: ctx.endpoint.name,
      status: "warn",
      findings: [
        {
          id: "PP-010",
          severity: "info",
          title: "No writer configured",
          detail: "The stability invariant needs a writer spec in the target config; none was found, so mutation-stability was not exercised.",
          fix: 'Add a writers[] entry (e.g. POST /api/items) to pageproof.config.json.',
        },
      ],
      stats: { requests: 0, items: 0, durationMs: Math.round(performance.now() - t0), writerRequests: 0 },
    };
  }

  // Baseline walk on the pristine store: the ids that MUST survive the run.
  await ctx.reset();
  const baseline = await ctx.walk({ cap: CAP });
  const preExisting = baseline.keys.map(String);

  // Rewind to the seed state, then start the reader and the writer together.
  await ctx.reset();
  const writer = startWriter(ctx, ctx.writer);
  await sleep(READER_START_DELAY_MS);
  const reader = await pacedWalk(ctx);
  await writer.promise;

  // Duplicated rows delivered by the reader.
  const counts = new Map<string, number>();
  for (const k of reader.keys) counts.set(String(k), (counts.get(String(k)) ?? 0) + 1);
  const duplicateIds = [...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k);
  if (duplicateIds.length > 0) {
    findings.push({
      id: "PP-003",
      severity: "high",
      title: "Concurrent inserts duplicated rows for the reader",
      detail:
        `While a writer inserted ${writer.state.count} row(s), paging ${ctx.endpoint.path} (mode=${ctx.endpoint.mode}) ` +
        `delivered the same ${ctx.endpoint.uniqueKey} more than once: ${duplicateIds.join(", ")}. ` +
        `Every insert shifted rows across page windows, so the client received rows it already had.`,
      evidence: { duplicateIds },
      fix: "Switch this endpoint to keyset/cursor pagination: anchor the next page on the last-seen (sortKey, uniqueKey) tuple instead of a numeric offset.",
    });
  }

  // Pre-existing rows the reader never saw (adds-only writer must lose nothing).
  const seen = new Set(reader.keys.map(String));
  const skippedIds = preExisting.filter((k) => !seen.has(k));
  if (skippedIds.length > 0) {
    findings.push({
      id: "PP-004",
      severity: "medium",
      title: "Pre-existing rows went missing during concurrent inserts",
      detail:
        `${skippedIds.length} row(s) that existed before the writer started were never delivered to the reader: ` +
        `${skippedIds.join(", ")}. Inserts pushed them past the reader's window before it arrived.`,
      evidence: { skippedIds },
      fix: "Rows should only ever be appended for an adds-only writer; check that the page window is computed against a stable sort, not a shifting index.",
    });
  }

  const durationMs = Math.round(performance.now() - t0);
  return {
    invariant: "stability",
    endpoint: ctx.endpoint.name,
    status: findings.length > 0 ? "fail" : "pass",
    findings,
    stats: {
      requests: reader.requests.length,
      items: reader.keys.length,
      durationMs,
      baselineItems: preExisting.length,
      writerRequests: writer.state.count,
      writerStatuses: writer.statuses.join(","),
      writerTimeline: writer.timeline,
    },
  };
}
