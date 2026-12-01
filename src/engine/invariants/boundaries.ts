/**
 * Invariant: boundaries — hostile pagination input (negative page, zero/negative
 * limits, huge limits, garbage cursors) must be rejected with 4xx, never 500,
 * and must never silently return data from the wrong end of the list.
 */
import type { Finding, InvariantResult, RunContext } from "../types.js";

interface BoundaryProbe {
  name: string;
  query: { page?: number; cursor?: string; limit?: number };
}

const OFFSET_PROBES: BoundaryProbe[] = [
  { name: "page=-1", query: { page: -1 } },
  { name: "limit=0", query: { limit: 0 } },
  { name: "limit=-5", query: { limit: -5 } },
  { name: "limit=500", query: { limit: 500 } },
  { name: "page=0 (valid)", query: { page: 0 } },
];

const CURSOR_PROBES: BoundaryProbe[] = [
  { name: 'cursor="garbage"', query: { cursor: "garbage" } },
  { name: "limit=0", query: { limit: 0 } },
  { name: "limit=-5", query: { limit: -5 } },
  { name: "limit=500", query: { limit: 500 } },
];

export async function runBoundaries(ctx: RunContext): Promise<InvariantResult> {
  const t0 = performance.now();
  const findings: Finding[] = [];
  const probes: Array<{ probe: string; status: number; itemCount: number; ms: number }> = [];

  await ctx.reset();

  const list = ctx.endpoint.mode === "offset" ? OFFSET_PROBES : CURSOR_PROBES;
  for (const p of list) {
    const { outcome, items } = await ctx.page(p.query);
    probes.push({
      probe: p.name,
      status: outcome.status,
      itemCount: items.length,
      ms: Math.round(outcome.ms),
    });
  }

  const requests = probes.length;
  const items = probes.reduce((n, p) => n + p.itemCount, 0);

  const serverErrors = probes.filter((p) => p.status >= 500);
  if (serverErrors.length > 0) {
    findings.push({
      id: "PP-007",
      severity: "high",
      title: "Boundary probe returned a server error",
      detail:
        `Probes ${serverErrors.map((p) => `${p.probe} → ${p.status}`).join(", ")} on ${ctx.endpoint.path} came back ` +
        `as 5xx. Malformed pagination input crashed the handler instead of being rejected with 4xx — ` +
        `a hostile or buggy client can take this endpoint down.`,
      evidence: { probes: serverErrors },
      fix: "Validate pagination parameters at the boundary: return 400 for invalid values and clamp limit to a sane maximum (e.g. 100) instead of throwing.",
    });
  }

  if (ctx.endpoint.mode === "offset") {
    const negativeData = probes.filter((p) => p.probe.startsWith("page=-") && p.status >= 200 && p.status < 300 && p.itemCount > 0);
    if (negativeData.length > 0) {
      findings.push({
        id: "PP-008",
        severity: "medium",
        title: "Negative page index returns data",
        detail:
          `page=-1 was accepted with HTTP 200 and returned ${negativeData[0].itemCount} row(s) from ${ctx.endpoint.path}. ` +
          `An unguarded slice((page-1)*limit, page*limit) with a negative index reads from the tail of the list — ` +
          `clients silently receive the wrong window instead of an error.`,
        evidence: { probes: negativeData },
        fix: "Reject page < 1 with 400 (or clamp to the first page) before computing the slice.",
      });
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  return {
    invariant: "boundaries",
    endpoint: ctx.endpoint.name,
    status: findings.length > 0 ? "fail" : "pass",
    findings,
    stats: {
      requests,
      items,
      durationMs,
      probeStatuses: probes.map((p) => `${p.probe}→${p.status}`).join(", "),
    },
  };
}
