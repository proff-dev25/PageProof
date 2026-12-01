/**
 * Runner — executes the invariant battery against every endpoint of a target.
 * Per endpoint, sequentially: reset fixture → completeness → cursorSoundness →
 * boundaries → totals → stability LAST (stability mutates the store).
 */
import type {
  EndpointSpec,
  FetchOutcome,
  ListResponse,
  RunContext,
  RunReport,
  TargetConfig,
  WalkResult,
} from "./types.js";
import { VERSION } from "./types.js";
import { registry } from "./invariants/index.js";

export interface RunOptions {
  /** restrict to these endpoint names (default: all) */
  endpoints?: string[];
  /** restrict to these invariant names, registry order preserved (default: all) */
  invariants?: string[];
}

const WALK_CAP = 500;
const RESET_PATH = "/api/test/reset";

/** Timed fetch against the target base URL; never throws. */
async function timedFetch<T>(baseUrl: string, path: string, init?: RequestInit): Promise<FetchOutcome<T>> {
  const t0 = performance.now();
  try {
    const res = await fetch(baseUrl + path, init);
    const ms = performance.now() - t0;
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // non-JSON body (e.g. an HTML error page) — keep it as text only
    }
    return { status: res.status, ok: res.ok, ms: Math.round(ms), body: body as T, text };
  } catch {
    return { status: 0, ok: false, ms: Math.round(performance.now() - t0), body: null };
  }
}

function buildPageQuery(endpoint: EndpointSpec, q: { page?: number; cursor?: string | null; limit?: number }): string {
  const parts: string[] = [];
  if (q.page !== undefined) parts.push(`${endpoint.pageParam ?? "page"}=${encodeURIComponent(String(q.page))}`);
  // Cursor tokens are emitted URL-safe by the target; pass them through verbatim.
  if (q.cursor !== undefined && q.cursor !== null) parts.push(`${endpoint.cursorParam ?? "cursor"}=${q.cursor}`);
  if (q.limit !== undefined) parts.push(`${endpoint.limitParam}=${encodeURIComponent(String(q.limit))}`);
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

export function makeContext(config: TargetConfig, endpoint: EndpointSpec): RunContext {
  const baseUrl = config.baseUrl.replace(/\/+$/, "");
  const keyOf = (item: Record<string, unknown>) => String(item[endpoint.uniqueKey]);

  // Config-level headers (e.g. Authorization) are merged into every request;
  // init-level headers (like the writer's content-type) win on conflict.
  const globalHeaders = config.headers ?? {};

  const fetchHelper = <T>(path: string, init: RequestInit = {}) =>
    timedFetch<T>(baseUrl, path, { ...init, headers: { ...globalHeaders, ...(init.headers ?? {}) } });

  const reset = async (): Promise<void> => {
    await fetchHelper(RESET_PATH, { method: "POST" });
  };

  const insertOne = async (): Promise<FetchOutcome<unknown> | null> => {
    const writer = config.writers?.[0];
    if (!writer) return null;
    const headers = writer.request.body !== undefined ? { "content-type": "application/json" } : undefined;
    return fetchHelper(writer.request.path, {
      method: writer.request.method,
      headers,
      body: writer.request.body !== undefined ? JSON.stringify(writer.request.body) : undefined,
    });
  };

  const page = async (q: { page?: number; cursor?: string | null; limit?: number }) => {
    const outcome = await fetchHelper<ListResponse>(endpoint.path + buildPageQuery(endpoint, q));
    const body = outcome.body;
    const items = body && Array.isArray(body.items) ? (body.items as Record<string, unknown>[]) : [];
    return { outcome, items };
  };

  const walk = async (opts?: { cap?: number }): Promise<WalkResult> => {
    const cap = opts?.cap ?? WALK_CAP;
    const keys: (string | number)[] = [];
    const requests: WalkResult["requests"] = [];
    let total: number | null = null;
    const limit = endpoint.defaultLimit;

    if (endpoint.mode === "offset") {
      for (let page0 = 1; page0 <= cap; page0++) {
        const r = await page({ page: page0, limit });
        requests.push({
          url: `${endpoint.path}${buildPageQuery(endpoint, { page: page0, limit })}`,
          status: r.outcome.status,
          ms: Math.round(r.outcome.ms),
          itemCount: r.items.length,
        });
        if (!r.outcome.ok) break; // hard error aborts the walk
        if (r.outcome.body && typeof r.outcome.body.total === "number") total = r.outcome.body.total;
        if (r.items.length === 0) break; // empty page terminates the offset walk
        for (const it of r.items) keys.push(keyOf(it));
      }
    } else {
      let cursor: string | null = null;
      for (let i = 0; i < cap; i++) {
        const r = await page({ cursor, limit });
        requests.push({
          url: `${endpoint.path}${buildPageQuery(endpoint, { cursor, limit })}`,
          status: r.outcome.status,
          ms: Math.round(r.outcome.ms),
          itemCount: r.items.length,
        });
        if (!r.outcome.ok) break;
        if (r.outcome.body && typeof r.outcome.body.total === "number") total = r.outcome.body.total;
        if (r.items.length === 0) break;
        for (const it of r.items) keys.push(keyOf(it));
        cursor = r.outcome.body?.nextCursor ?? null;
        if (!cursor) break;
      }
    }

    return { keys, total, requests };
  };

  return {
    baseUrl,
    endpoint,
    writer: config.writers?.[0],
    fetch: fetchHelper,
    reset,
    walk,
    page,
    insertOne,
  };
}

/** Run the invariant battery. Returns the full RunReport (--json shape). */
export async function runTarget(config: TargetConfig, opts: RunOptions = {}): Promise<RunReport> {
  const t0 = performance.now();
  const results = [];

  const endpoints = config.endpoints.filter(
    (e) => !opts.endpoints || opts.endpoints.length === 0 || opts.endpoints.includes(e.name),
  );

  for (const endpoint of endpoints) {
    const ctx = makeContext(config, endpoint);
    await ctx.reset(); // deterministic starting point for this endpoint's battery
    for (const inv of registry) {
      if (opts.invariants && opts.invariants.length > 0 && !opts.invariants.includes(inv.name)) continue;
      results.push(await inv.run(ctx));
    }
  }

  const pass = results.filter((r) => r.status === "pass").length;
  const fail = results.filter((r) => r.status === "fail").length;
  const warn = results.filter((r) => r.status === "warn").length;

  return {
    meta: {
      tool: "pageproof",
      version: VERSION,
      generatedAt: new Date().toISOString(),
      target: config.name,
      baseUrl: config.baseUrl,
    },
    results,
    stats: {
      totalRequests: results.reduce((n, r) => n + Number(r.stats.requests ?? 0), 0),
      durationMs: Math.round(performance.now() - t0),
      pass,
      fail,
      warn,
    },
  };
}
