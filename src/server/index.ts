/**
 * PageProof web server — the UI-facing half of CLI ⇄ UI parity.
 *
 * Boot sequence: start the bundled demo fixture (on demand) → kick off a full
 * demo run in the background → serve the SPA + JSON API on PORT (default 3102).
 */
import express from "express";
import { existsSync, readFileSync, statSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTarget, registry, VERSION, type RunReport, type TargetConfig } from "../engine/index.js";
import { mdToHtml, reportToMarkdown } from "../md.js";

const PORT = Number(process.env.PORT) || 3102;
const FIXTURE_PORT = 3112;
const FIXTURE_BASE_URL = `http://127.0.0.1:${FIXTURE_PORT}`;

const FIXTURE_PATH = fileURLToPath(new URL("../../fixtures/demo-api/server.ts", import.meta.url));
const DEMO_CONFIG_PATH = fileURLToPath(new URL("../../fixtures/demo-api/pageproof.config.json", import.meta.url));
const DOCS_PATH = fileURLToPath(new URL("../../docs/DOCS.md", import.meta.url));
const UI_DIR = path.dirname(fileURLToPath(new URL("../ui/index.html", import.meta.url)));

const demoConfig = JSON.parse(readFileSync(DEMO_CONFIG_PATH, "utf8")) as TargetConfig;

// --------------------------------------------------- custom target config ----
/**
 * Resolve the run target from a /api/run body, enabling "prove any paginated API":
 *   - `config`     → full TargetConfig JSON in the request body
 *   - `configPath` → path to a pageproof.config.json on this machine (CLI parity)
 *   - neither      → the bundled demo fixture config (behavior unchanged)
 * Throws a user-actionable Error (→ HTTP 400) on invalid input.
 */
function resolveRunConfig(body: { config?: unknown; configPath?: unknown }): TargetConfig {
  if (body.config === undefined && body.configPath === undefined) return demoConfig;

  let raw: unknown;
  if (body.config !== undefined) {
    raw = body.config;
  } else {
    const p = typeof body.configPath === "string" ? body.configPath.trim() : "";
    if (!p) throw new Error('"configPath" must be a non-empty string');
    const abs = path.resolve(p.startsWith("/") ? p : path.join(process.cwd(), p));
    if (!existsSync(abs)) throw new Error(`config file does not exist: ${abs}`);
    if (!statSync(abs).isFile()) throw new Error(`config path is not a file: ${abs}`);
    try {
      raw = JSON.parse(readFileSync(abs, "utf8"));
    } catch (err) {
      throw new Error(`config file is not valid JSON: ${(err as Error).message}`);
    }
  }
  return validateTargetConfig(raw);
}

function validateTargetConfig(raw: unknown): TargetConfig {
  const fail = (msg: string): never => {
    throw new Error(`invalid target config — ${msg}`);
  };
  if (typeof raw !== "object" || raw === null) fail("expected a JSON object");
  const c = raw as Record<string, unknown>;
  const baseUrl = typeof c.baseUrl === "string" ? c.baseUrl.trim() : "";
  if (!/^https?:\/\//.test(baseUrl)) fail('"baseUrl" must start with http:// or https://');
  if (!Array.isArray(c.endpoints) || c.endpoints.length === 0) fail('"endpoints" must be a non-empty array');

  const endpoints = (c.endpoints as unknown[]).map((e, i) => {
    if (typeof e !== "object" || e === null) fail(`endpoints[${i}] must be an object`);
    const ep = e as Record<string, unknown>;
    const name = typeof ep.name === "string" && ep.name.trim() ? ep.name.trim() : `endpoint-${i + 1}`;
    if (typeof ep.path !== "string" || !ep.path.startsWith("/")) fail(`endpoints[${i}].path must start with "/"`);
    const mode = ep.mode === "cursor" ? "cursor" : ep.mode === "offset" ? "offset" : null;
    if (!mode) fail(`endpoints[${i}].mode must be "offset" or "cursor"`);
    if (typeof ep.limitParam !== "string" || !ep.limitParam) fail(`endpoints[${i}].limitParam is required`);
    if (typeof ep.uniqueKey !== "string" || !ep.uniqueKey) fail(`endpoints[${i}].uniqueKey is required (e.g. "id")`);
    const defaultLimit = Number(ep.defaultLimit ?? 10);
    if (!Number.isFinite(defaultLimit) || defaultLimit < 1) fail(`endpoints[${i}].defaultLimit must be a number ≥ 1`);
    const out: Record<string, unknown> = {
      name,
      path: ep.path,
      mode,
      limitParam: ep.limitParam,
      defaultLimit,
      uniqueKey: ep.uniqueKey,
    };
    if (typeof ep.pageParam === "string" && ep.pageParam) out.pageParam = ep.pageParam;
    if (typeof ep.cursorParam === "string" && ep.cursorParam) out.cursorParam = ep.cursorParam;
    return out;
  }) as unknown as TargetConfig["endpoints"];

  let writers: TargetConfig["writers"] = [];
  if (c.writers !== undefined) {
    if (!Array.isArray(c.writers)) fail('"writers" must be an array');
    writers = (c.writers as unknown[]).map((w, i) => {
      if (typeof w !== "object" || w === null) fail(`writers[${i}] must be an object`);
      const wr = w as Record<string, unknown>;
      const req = (typeof wr.request === "object" && wr.request !== null ? wr.request : {}) as Record<string, unknown>;
      if (typeof req.path !== "string" || !req.path) fail(`writers[${i}].request.path is required`);
      const count = Number(wr.count ?? 1);
      if (!Number.isFinite(count) || count < 1) fail(`writers[${i}].count must be ≥ 1`);
      const intervalMs = Number(wr.intervalMs ?? 100);
      if (!Number.isFinite(intervalMs) || intervalMs < 0) fail(`writers[${i}].intervalMs must be ≥ 0`);
      return {
        name: typeof wr.name === "string" && wr.name ? wr.name : `writer-${i + 1}`,
        request: { method: typeof req.method === "string" ? req.method : "POST", path: req.path, ...(req.body !== undefined ? { body: req.body } : {}) },
        count,
        intervalMs,
      };
    }) as TargetConfig["writers"];
  }

  return { name: typeof c.name === "string" && c.name.trim() ? c.name.trim() : "custom", baseUrl, endpoints, writers, headers: parseHeaders(c.headers) };
}

/**
 * Optional `headers` — an object of string → string merged into every request
 * the engine makes (auth for real APIs). Absent/empty → undefined (no change).
 */
function parseHeaders(raw: unknown): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error('invalid target config — "headers" must be an object of string → string');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") throw new Error(`invalid target config — headers["${k}"] must be a string`);
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

let fixtureChild: ChildProcess | null = null;
let lastReport: RunReport | null = null;
let bootError: string | null = null;

// ------------------------------------------------------- run history (pro) ----
/** In-memory ring buffer of recent runs — newest first — for the UI history card. */
interface HistoryEntry {
  id: number;
  at: string;
  target: string;
  summary: string;
  report: RunReport;
}
const HISTORY_LIMIT = 8;
const history: HistoryEntry[] = [];
let historySeq = 0;

function recordRun(report: RunReport): void {
  history.unshift({
    id: ++historySeq,
    at: report.meta.generatedAt,
    target: `${report.meta.target} (${report.meta.baseUrl})`,
    summary: `${report.stats.pass} pass · ${report.stats.fail} fail · ${report.stats.warn} warn · ${report.stats.totalRequests} req`,
    report,
  });
  if (history.length > HISTORY_LIMIT) history.pop();
}

// ------------------------------------------------------------- fixture ----
async function fixtureUp(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${FIXTURE_BASE_URL}/api/state`, { signal: AbortSignal.timeout(400) });
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function startFixture(): Promise<boolean> {
  if (await fixtureUp(400)) return true; // already running (ours or external)
  if (!fixtureChild) {
    fixtureChild = spawn(process.execPath, [FIXTURE_PATH], {
      stdio: ["ignore", "ignore", "pipe"], // bun/node runs the TS fixture directly
      env: { ...process.env, PORT: String(FIXTURE_PORT) }, // never inherit our own port
    });
    fixtureChild.stderr?.on("data", (d: Buffer) => process.stderr.write(`[fixture] ${d}`));
    fixtureChild.on("exit", () => {
      fixtureChild = null;
    });
  }
  return fixtureUp(5000);
}

async function stopFixture(): Promise<boolean> {
  if (!fixtureChild) return false; // nothing we own to stop
  const child = fixtureChild;
  child.kill("SIGTERM");
  fixtureChild = null;
  await new Promise((r) => setTimeout(r, 200));
  return true;
}

// ----------------------------------------------------------------- app ----
const app = express();
app.use(express.json());
app.set("etag", false);
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

/** Serialize runs so concurrent /api/run calls never interleave fixture resets. */
let runChain: Promise<unknown> = Promise.resolve();

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    name: "pageproof",
    version: VERSION,
    uptimeSec: Math.round(process.uptime()),
    fixtureRunning: fixtureChild !== null,
  });
});

app.get("/api/configs", (_req, res) => {
  res.json({
    configs: [
      {
        name: demoConfig.name,
        source: "bundled",
        baseUrl: demoConfig.baseUrl,
        endpoints: demoConfig.endpoints,
        writers: demoConfig.writers,
      },
    ],
    invariants: registry.map((i) => ({ name: i.name, description: i.description })),
  });
});

app.post("/api/run", (req, res) => {
  const body = (req.body ?? {}) as { invariants?: string[]; endpoints?: string[]; config?: unknown; configPath?: unknown };
  let config: TargetConfig;
  try {
    config = resolveRunConfig(body);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  runChain = runChain
    .then(async () => {
      const report = await runTarget(config, {
        invariants: Array.isArray(body.invariants) ? body.invariants : undefined,
        endpoints: Array.isArray(body.endpoints) ? body.endpoints : undefined,
      });
      lastReport = report;
      recordRun(report);
      res.json(report);
    })
    .catch((err: Error) => {
      res.status(500).json({ error: err.message });
    });
});

app.get("/api/history", (_req, res) => {
  res.json({
    entries: history.map((e) => ({ id: e.id, at: e.at, target: e.target, summary: e.summary, report: e.report })),
  });
});

app.get("/api/export", (req, res) => {
  if (!lastReport) {
    res.status(404).json({ error: bootError ? `boot run failed: ${bootError}` : "no report yet — run the invariants first" });
    return;
  }
  const format = req.query.format === "md" ? "md" : "json";
  if (format === "md") {
    res.set("Content-Type", "text/markdown; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="pageproof-report.md"');
    res.send(reportToMarkdown(lastReport));
    return;
  }
  res.set("Content-Type", "application/json; charset=utf-8");
  res.set("Content-Disposition", 'attachment; filename="pageproof-report.json"');
  res.send(JSON.stringify(lastReport, null, 2));
});

app.get("/api/report", (_req, res) => {
  if (!lastReport) {
    res.status(404).json({ error: bootError ? `boot run failed: ${bootError}` : "no report yet — boot run in progress" });
    return;
  }
  res.json(lastReport);
});

app.get("/api/fixture/status", (_req, res) => {
  res.json({ running: fixtureChild !== null, pid: fixtureChild?.pid ?? null, port: FIXTURE_PORT });
});

app.post("/api/fixture/start", async (_req, res) => {
  const ok = await startFixture();
  res.json({ started: ok, running: fixtureChild !== null, pid: fixtureChild?.pid ?? null, port: FIXTURE_PORT });
});

app.post("/api/fixture/stop", async (_req, res) => {
  const stopped = await stopFixture();
  res.json({ stopped, running: fixtureChild !== null, pid: fixtureChild?.pid ?? null, port: FIXTURE_PORT });
});

app.get("/api/docs", (_req, res) => {
  try {
    const markdown = readFileSync(DOCS_PATH, "utf8");
    res.json({ markdown, html: mdToHtml(markdown) });
  } catch (err) {
    res.status(500).json({ error: `docs unavailable: ${(err as Error).message}` });
  }
});

// ------------------------------------------------------------- UI ----
app.get("/", (_req, res) => {
  try {
    const html = readFileSync(path.join(UI_DIR, "index.html"), "utf8").replaceAll("__XT_PORT__", String(PORT));
    res.type("html").send(html);
  } catch (err) {
    res.status(500).type("text").send(`UI unavailable: ${(err as Error).message}`);
  }
});
app.use(express.static(UI_DIR, { etag: false, setHeaders: (res) => res.set("Cache-Control", "no-store") }));

// ------------------------------------------------------------- boot ----
const server = app.listen(PORT, () => {
  console.log(`pageproof listening on http://127.0.0.1:${PORT}`);
});

void (async () => {
  try {
    const ok = await startFixture();
    if (!ok) throw new Error("demo fixture did not become ready within 5s");
    const report = await runTarget(demoConfig);
    lastReport = report;
    recordRun(report);
    console.log(`boot demo run complete: ${report.stats.pass} pass · ${report.stats.fail} fail · ${report.stats.warn} warn`);
  } catch (err) {
    bootError = (err as Error).message;
    console.error(`boot demo run failed (non-fatal): ${bootError}`);
  }
})();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    if (fixtureChild) fixtureChild.kill("SIGTERM");
    process.exit(0);
  });
}
