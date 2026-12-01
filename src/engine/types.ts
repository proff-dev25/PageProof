/** PageProof engine — shared types. */

/** Single source of truth for the tool version (CLI banner, reports, server). */
export const VERSION = "0.1.0";

/** Pagination mode of the endpoint under test. */
export type EndpointMode = "offset" | "cursor";

/** One list endpoint declared in the target config. */
export interface EndpointSpec {
  name: string;
  path: string;
  mode: EndpointMode;
  /** offset mode */
  pageParam?: string;
  /** cursor mode */
  cursorParam?: string;
  limitParam: string;
  defaultLimit: number;
  /** property that uniquely identifies a row (e.g. "id") */
  uniqueKey: string;
}

/** A mutation generator fired during the stability invariant. */
export interface WriterSpec {
  name: string;
  request: {
    method: string;
    path: string;
    body?: unknown;
  };
  count: number;
  intervalMs: number;
}

/** pageproof.config.json */
export interface TargetConfig {
  name: string;
  baseUrl: string;
  endpoints: EndpointSpec[];
  writers: WriterSpec[];
  /**
   * Optional HTTP headers merged into EVERY request the engine makes
   * (page fetches, resets, writer inserts) — e.g. auth for real APIs:
   * `{ "Authorization": "Bearer …" }`. Per-request headers win on conflict.
   */
  headers?: Record<string, string>;
}

/** A single list response (contract: {items, total, nextCursor?}). */
export interface ListResponse<T = Record<string, unknown>> {
  items: T[];
  total: number;
  nextCursor?: string | null;
}

/** Evidence attached to a finding. */
export interface FindingEvidence {
  duplicateIds?: string[];
  skippedIds?: string[];
  probes?: Array<Record<string, unknown>>;
  [k: string]: unknown;
}

/** One concrete problem (or note) discovered by an invariant. */
export interface Finding {
  id: string; // "PP-001" …
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  detail: string;
  evidence?: FindingEvidence;
  fix?: string;
}

/** Per-request bookkeeping collected while walking pages. */
export interface RequestStat {
  url: string;
  status: number;
  ms: number;
  itemCount: number;
  /** epoch-ms timestamp — used by the writer timeline in the UI */
  ts?: number;
}

/** Result of running one invariant against one endpoint. */
export interface InvariantResult {
  invariant: string;
  endpoint: string;
  status: "pass" | "fail" | "warn";
  findings: Finding[];
  stats: {
    requests: number;
    items: number;
    durationMs: number;
    /** invariant-specific extras (writerRequests, probe statuses, …) */
    [k: string]: number | string | boolean | RequestStat[];
  };
}

/** Full run output (also the --json shape). */
export interface RunReport {
  meta: {
    tool: "pageproof";
    version: string;
    generatedAt: string;
    target: string;
    baseUrl: string;
  };
  results: InvariantResult[];
  stats: {
    totalRequests: number;
    durationMs: number;
    pass: number;
    fail: number;
    warn: number;
  };
}

/** Execution context handed to each invariant run(). */
export interface RunContext {
  baseUrl: string;
  endpoint: EndpointSpec;
  writer?: WriterSpec;
  /** timed fetch returning {status, ok, ms, body} */
  fetch: <T = unknown>(path: string, init?: RequestInit) => Promise<FetchOutcome<T>>;
  /** POST /api/test/reset on the fixture target */
  reset: () => Promise<void>;
  /** walk the whole list in pages; returns seen keys in order + request stats */
  walk: (opts?: { cap?: number }) => Promise<WalkResult>;
  /** fetch one page by explicit params (offset page or cursor string) */
  page: (
    query: { page?: number; cursor?: string | null; limit?: number },
  ) => Promise<{ outcome: FetchOutcome<ListResponse>; items: Record<string, unknown>[] }>;
  /** fire one writer insert (the first configured writer); null when no writer */
  insertOne: () => Promise<FetchOutcome<unknown> | null>;
}

export interface FetchOutcome<T = unknown> {
  status: number;
  ok: boolean;
  ms: number;
  body: T | null; // parsed JSON when possible, else null
  text?: string;
}

export interface WalkResult {
  /** ordered list of uniqueKey values as they appeared page by page */
  keys: (string | number)[];
  total: number | null;
  requests: RequestStat[];
  /** nextCursor observed on the final page (cursor mode) */
  endCursor?: string | null;
}
