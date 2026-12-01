/** Invariant: completeness — a full mutation-free walk must see every row exactly once. */
import type { Finding, InvariantResult, RunContext } from "../types.js";

const CAP = 500;

export async function runCompleteness(ctx: RunContext): Promise<InvariantResult> {
  const t0 = performance.now();
  const findings: Finding[] = [];

  await ctx.reset();

  // Primary walk — nothing mutates while we walk.
  const walk1 = await ctx.walk({ cap: CAP });
  // Comparison walk — an independent second pass over the same, still-frozen list.
  const walk2 = await ctx.walk({ cap: CAP });

  // Duplicated rows inside a single walk.
  const counts = new Map<string, number>();
  for (const k of walk1.keys) counts.set(String(k), (counts.get(String(k)) ?? 0) + 1);
  const duplicateIds = [...counts.entries()].filter(([, n]) => n > 1).map(([k]) => k);
  if (duplicateIds.length > 0) {
    findings.push({
      id: "PP-001",
      severity: "high",
      title: "Duplicate rows in a single mutation-free walk",
      detail:
        `A full walk of ${ctx.endpoint.path} (mode=${ctx.endpoint.mode}) visited the same ` +
        `${ctx.endpoint.uniqueKey} more than once while nothing was writing to the store: ` +
        `${duplicateIds.join(", ")}. Consumers paging through this endpoint will render the same row twice.`,
      evidence: { duplicateIds },
      fix: "Make the page window disjoint: for cursor mode keep the keyset predicate strictly greater/less-than the last seen tuple; for offset mode guard against rows shifting between page fetches.",
    });
  }

  // Rows the comparison walk saw but the primary walk missed.
  const seen = new Set(walk1.keys.map(String));
  const skippedIds = [...new Set(walk2.keys.map(String))].filter((k) => !seen.has(k));
  if (skippedIds.length > 0) {
    findings.push({
      id: "PP-002",
      severity: "medium",
      title: "Rows missing from the primary walk",
      detail:
        `A second, independent walk of ${ctx.endpoint.path} found ${skippedIds.length} row(s) the first walk ` +
        `never delivered: ${skippedIds.join(", ")}. Pages are skipping data even without concurrent writes.`,
      evidence: { skippedIds },
      fix: "Recheck the window math (off-by-one on the slice or keyset predicate) — rows are being dropped between consecutive pages.",
    });
  }

  const durationMs = Math.round(performance.now() - t0);
  return {
    invariant: "completeness",
    endpoint: ctx.endpoint.name,
    status: findings.length > 0 ? "fail" : "pass",
    findings,
    stats: {
      requests: walk1.requests.length + walk2.requests.length,
      items: walk1.keys.length,
      durationMs,
      secondWalkItems: walk2.keys.length,
      total: walk1.total ?? -1,
    },
  };
}
