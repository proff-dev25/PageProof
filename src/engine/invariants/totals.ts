/** Invariant: totals — the reported `total` must match the number of rows actually walked. */
import type { Finding, InvariantResult, RunContext } from "../types.js";

const CAP = 500;

export async function runTotals(ctx: RunContext): Promise<InvariantResult> {
  const t0 = performance.now();
  const findings: Finding[] = [];

  await ctx.reset();

  const walk = await ctx.walk({ cap: CAP });
  const walked = walk.keys.length;
  const total = walk.total;

  if (total === null || total === undefined || Number(total) !== walked) {
    findings.push({
      id: "PP-009",
      severity: "low",
      title: "Reported total does not match the walked row count",
      detail:
        `${ctx.endpoint.path} reported total=${String(total)} but a full walk collected ${walked} row(s). ` +
        `Clients that trust the total for page math will mis-render "load more" UIs and skip or over-fetch pages.`,
      evidence: { reportedTotal: total === null || total === undefined ? null : Number(total), walkedCount: walked },
      fix: "Compute total from the same source of truth that serves the rows, in the same transaction/snapshot when possible.",
    });
  }

  return {
    invariant: "totals",
    endpoint: ctx.endpoint.name,
    status: findings.length > 0 ? "warn" : "pass",
    findings,
    stats: {
      requests: walk.requests.length,
      items: walked,
      durationMs: Math.round(performance.now() - t0),
      reportedTotal: total === null || total === undefined ? -1 : Number(total),
    },
  };
}
