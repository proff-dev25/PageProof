/**
 * PageProof CLI — run pagination-correctness invariants against a live REST API.
 *
 * Exit codes: 0 = clean, 1 = any invariant failed, 2 = usage error.
 */
import { Command, CommanderError } from "commander";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTarget, registry, VERSION, type RunReport, type TargetConfig } from "../engine/index.js";

// ---------------------------------------------------------------- paths ----
const PKG_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DEMO_CONFIG_PATH = fileURLToPath(new URL("../../fixtures/demo-api/pageproof.config.json", import.meta.url));
const FIXTURE_PATH = fileURLToPath(new URL("../../fixtures/demo-api/server.ts", import.meta.url));
const FIXTURE_BASE_URL = "http://127.0.0.1:3112";

// ---------------------------------------------------------------- colors ----
const isTTY = process.stdout.isTTY === true;
const paint = (code: string, s: string) => (isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);
const C = {
  bold: (s: string) => paint("1", s),
  dim: (s: string) => paint("2", s),
  red: (s: string) => paint("31", s),
  green: (s: string) => paint("32", s),
  yellow: (s: string) => paint("33", s),
  violet: (s: string) => paint("35", s),
};

const GLYPH = { pass: "✓", fail: "✗", warn: "!" } as const;
const statusColor = (s: "pass" | "fail" | "warn") =>
  s === "pass" ? C.green : s === "fail" ? C.red : C.yellow;

// ---------------------------------------------------------------- config ----
function loadConfig(spec: string): { config: TargetConfig; bundled: boolean } {
  if (spec === "demo") {
    return { config: JSON.parse(readFileSync(DEMO_CONFIG_PATH, "utf8")) as TargetConfig, bundled: true };
  }
  const file = path.isAbsolute(spec) ? spec : path.resolve(spec);
  return { config: JSON.parse(readFileSync(file, "utf8")) as TargetConfig, bundled: false };
}

// ------------------------------------------------------- fixture plumbing ----
async function fixtureReachable(baseUrl: string, timeoutMs = 500): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/state`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Spawn the bundled demo fixture (bun runs TS directly) and wait until it serves. */
async function spawnFixture(): Promise<ReturnType<typeof spawn>> {
  const child = spawn(process.execPath, [FIXTURE_PATH], {
    stdio: "ignore",
    env: { ...process.env, PORT: "3112" }, // never inherit a colliding PORT
  });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await fixtureReachable(FIXTURE_BASE_URL, 400)) return child;
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill("SIGTERM");
  throw new Error("bundled demo fixture did not become ready within 5s");
}

/** Ensure the demo target is reachable; spawn (and later kill) a fixture if not. */
async function ensureTarget(baseUrl: string): Promise<{ child: ReturnType<typeof spawn> | null }> {
  if (await fixtureReachable(baseUrl)) return { child: null };
  if (baseUrl.replace(/\/+$/, "") !== FIXTURE_BASE_URL) {
    throw new Error(`target ${baseUrl} is unreachable and PageProof only auto-spawns the bundled fixture at ${FIXTURE_BASE_URL}`);
  }
  const child = await spawnFixture();
  return { child };
}

// ---------------------------------------------------------------- render ----
function renderReport(report: RunReport): void {
  const { meta, results, stats } = report;
  console.log();
  console.log(
    `${C.bold("PageProof")} ${C.dim(`v${meta.version}`)} — target ${C.violet(meta.target)} ${C.dim(meta.baseUrl)}`,
  );

  const endpoints = [...new Set(results.map((r) => r.endpoint))];
  for (const epName of endpoints) {
    const rows = results.filter((r) => r.endpoint === epName);
    const spec = rows.length > 0 ? rows[0] : null;
    console.log();
    console.log(C.bold(`  ${epName}`) + C.dim(`  endpoint "${epName}"`));
    for (const r of rows) {
      const glyph = statusColor(r.status)(GLYPH[r.status]);
      const name = r.invariant.padEnd(16);
      const status = statusColor(r.status)(r.status.padEnd(5));
      const ids = r.findings.length > 0 ? C.bold(r.findings.map((f) => f.id).join(",").padEnd(15)) : C.dim("—".padEnd(15));
      const title = r.findings.length > 0 ? C.dim(r.findings[0].title) : C.dim("no findings");
      console.log(`  ${glyph} ${name} ${status} ${ids} ${title}`);
      for (const f of r.findings.slice(1)) {
        console.log(`  ${" ".repeat(4)}${"".padEnd(16)} ${" ".repeat(5)} ${C.dim(f.id)} ${C.dim(f.title)}`);
      }
    }
  }

  console.log();
  const parts = [
    C.green(`${stats.pass} pass`),
    stats.fail > 0 ? C.red(`${stats.fail} fail`) : C.dim("0 fail"),
    stats.warn > 0 ? C.yellow(`${stats.warn} warn`) : C.dim("0 warn"),
  ];
  console.log(`  ${C.bold("summary:")} ${parts.join(C.dim(" · "))} ${C.dim(`— ${stats.totalRequests} requests in ${(stats.durationMs / 1000).toFixed(2)}s`)}`);
  console.log();
}

const GOLDEN: Record<string, Record<string, string>> = {
  offset: { completeness: "pass", cursorSoundness: "warn", boundaries: "fail", totals: "pass", stability: "fail" },
  cursor: { completeness: "pass", cursorSoundness: "pass", boundaries: "pass", totals: "pass", stability: "pass" },
};

function isExpectedDemoOutcome(report: RunReport): boolean {
  for (const r of report.results) {
    const expected = GOLDEN[r.endpoint]?.[r.invariant];
    if (!expected || expected !== r.status) return false;
  }
  return Object.keys(GOLDEN).every((ep) => report.results.some((r) => r.endpoint === ep));
}

// ---------------------------------------------------------------- program ----
const program = new Command();
program
  .name("pageproof")
  .description("Prove your cursor survives concurrent inserts. Most don't.")
  .version(VERSION)
  .exitOverride();

program
  .command("run")
  .description("run the invariant battery against a target ('--config demo' uses the bundled fixture config)")
  .requiredOption("--config <path>", "path to pageproof.config.json, or 'demo'")
  .option("--endpoint <name>", "restrict to a single endpoint by name")
  .option("--invariant <name...>", "restrict to these invariants (repeatable)")
  .option("--json", "emit the full RunReport as JSON")
  .option("--out <file>", "write the RunReport JSON to this file (works with or without --json)")
  .option("--base-url <url>", "override the target baseUrl")
  .action(async (opts: { config: string; endpoint?: string; invariant?: string[]; json?: boolean; out?: string; baseUrl?: string }) => {
    let child: ReturnType<typeof spawn> | null = null;
    try {
      const { config } = loadConfig(opts.config);
      if (opts.baseUrl) config.baseUrl = opts.baseUrl;
      const spawned = await ensureTarget(config.baseUrl);
      child = spawned.child;
      const report = await runTarget(config, {
        endpoints: opts.endpoint ? [opts.endpoint] : undefined,
        invariants: opts.invariant,
      });
      if (opts.out) {
        const outPath = path.isAbsolute(opts.out) ? opts.out : path.resolve(opts.out);
        mkdirSync(path.dirname(outPath), { recursive: true });
        writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
        console.error(C.dim(`report written to ${outPath}`));
      }
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        renderReport(report);
      }
      process.exitCode = report.stats.fail > 0 ? 1 : 0;
    } catch (err) {
      console.error(C.red(`pageproof: ${(err as Error).message}`));
      process.exitCode = 2;
    } finally {
      if (child) child.kill("SIGTERM");
    }
  });

program
  .command("invariants")
  .description("print the invariant catalog")
  .action(() => {
    console.log();
    console.log(C.bold("PageProof invariants") + C.dim(" — run in registry order; stability mutates, so it goes last"));
    console.log();
    for (const inv of registry) {
      console.log(`  ${C.violet(inv.name.padEnd(16))} ${inv.description}`);
    }
    console.log();
  });

program
  .command("report")
  .description("pretty-print a saved RunReport JSON")
  .requiredOption("--file <path>", "path to a RunReport JSON file")
  .action((opts: { file: string }) => {
    try {
      const file = path.isAbsolute(opts.file) ? opts.file : path.resolve(opts.file);
      const report = JSON.parse(readFileSync(file, "utf8")) as RunReport;
      renderReport(report);
    } catch (err) {
      console.error(C.red(`pageproof: ${(err as Error).message}`));
      process.exitCode = 2;
    }
  });

program
  .command("demo")
  .description("spawn the bundled demo-api fixture, run the full battery, print the expected golden outcome")
  .action(async () => {
    let child: ReturnType<typeof spawn> | null = null;
    try {
      const { config } = loadConfig("demo");
      const spawned = await ensureTarget(config.baseUrl);
      child = spawned.child;
      const report = await runTarget(config);
      renderReport(report);
      const golden = isExpectedDemoOutcome(report);
      console.log(
        golden
          ? C.green(`  ✓ expected demo outcome — offset pagination drifts, cursor pagination holds`)
          : C.red(`  ✗ golden mismatch — demo fixture or invariants no longer match the documented pattern`),
      );
      console.log(
        C.dim(
          golden
            ? `  exits 0 when golden matches · exits 1 on mismatch (use pageproof run for CI gates)`
            : `  exits 1 — fix the fixture or update docs/GOLDEN if the change was intentional`,
        ),
      );
      console.log();
      process.exitCode = golden ? 0 : 1;
    } catch (err) {
      console.error(C.red(`pageproof: ${(err as Error).message}`));
      process.exitCode = 2;
    } finally {
      if (child) child.kill("SIGTERM");
    }
  });

try {
  await program.parseAsync(process.argv);
} catch (err) {
  if (err instanceof CommanderError) {
    if (err.code === "commander.helpDisplayed" || err.code === "commander.version") process.exit(0);
    console.error(C.red(`pageproof: ${err.message}`));
    process.exit(2);
  }
  throw err;
}
