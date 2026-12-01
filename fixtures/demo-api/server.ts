/**
 * Demo target API — deliberately imperfect in-memory pagination service.
 *
 * /api/items        offset pagination, WITH two planted bugs:
 *                     1. limit > 200  → unguarded throw → 500
 *                     2. page < 0     → JS slice(-N) returns tail data
 * /api/items-cursor keyset pagination, hardened (400s on garbage, clamps big limits)
 * POST /api/items   writer endpoint used by the stability invariant
 */
import express from "express";

const PORT = Number(process.env.PORT) || 3112;
const SEED_COUNT = 40;
const BASE_TS = 1700000000000;

interface Item {
  id: string;
  name: string;
  createdAt: number;
}

const app = express();
app.use(express.json());

let items: Item[] = [];
let counter = SEED_COUNT;

function resetState(): void {
  items = [];
  counter = SEED_COUNT;
  for (let n = 1; n <= SEED_COUNT; n++) {
    items.push({ id: `it-${n}`, name: `Item ${n}`, createdAt: BASE_TS + n * 1000 });
  }
}
resetState();

const numId = (id: string): number => {
  const m = /(\d+)$/.exec(id);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
};

/** Newest first; ties on createdAt broken by numeric id DESC — deterministic. */
const byNewest = (a: Item, b: Item): number =>
  b.createdAt - a.createdAt || numId(b.id) - numId(a.id);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Express 4 does not forward async errors — bridge them to next(err) so the planted throw yields a 500. */
const asyncH =
  (fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<unknown>) =>
  (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    fn(req, res, next).catch(next);
  };

app.post("/api/test/reset", (_req, res) => {
  resetState();
  res.json({ ok: true, count: items.length });
});

// ---- offset endpoint (buggy on purpose) ------------------------------------
app.get("/api/items", asyncH(async (req, res) => {
  await sleep(2); // artificial latency so concurrency interleaves realistically
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  const limit = req.query.limit === undefined ? 5 : Number(req.query.limit);

  // PLANTED BUG: huge limit is not clamped — it crashes the handler → 500.
  if (limit > 200) {
    throw new Error(`limit ${limit} exceeds the sanity bound (unguarded)`);
  }

  const sorted = [...items].sort(byNewest);
  const start = (page - 1) * limit; // PLANTED BUG: negative page → slice(-N) tail data
  res.json({ items: sorted.slice(start, start + limit), total: items.length });
}));

// unguarded error surface: the planted bug lands here as a bare 500
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    res.status(500).type("text").send(`internal error: ${err.message}`);
  },
);

// ---- keyset/cursor endpoint (hardened) --------------------------------------
/** Rows strictly *after* the cursor tuple in (createdAt DESC, id DESC) order. */
const afterCursor = (it: Item, ts: number, id: string): boolean =>
  it.createdAt < ts || (it.createdAt === ts && numId(it.id) < numId(id));

app.get("/api/items-cursor", async (req, res) => {
  await sleep(2);
  const limitRaw = req.query.limit === undefined ? 5 : Number(req.query.limit);
  if (!Number.isFinite(limitRaw) || limitRaw <= 0) {
    return res.status(400).json({ error: "invalid limit: must be a positive integer" });
  }
  const limit = limitRaw > 200 ? 100 : limitRaw; // clamp big limits, never 5xx

  const sorted = [...items].sort(byNewest);
  let start = 0;
  if (req.query.cursor !== undefined) {
    try {
      const parsed: unknown = JSON.parse(String(req.query.cursor));
      if (!Array.isArray(parsed) || parsed.length !== 2) throw new Error("bad tuple");
      const [ts, id] = parsed as [unknown, unknown];
      if (typeof ts !== "number" || typeof id !== "string") throw new Error("bad tuple");
      const idx = sorted.findIndex((it) => afterCursor(it, ts, id));
      start = idx === -1 ? sorted.length : idx;
    } catch {
      return res.status(400).json({ error: "invalid cursor" });
    }
  }

  const pageItems = sorted.slice(start, start + limit);
  const last = pageItems[pageItems.length - 1];
  const hasMore = pageItems.length === limit && start + limit < sorted.length;
  const nextCursor = last && hasMore ? encodeURIComponent(JSON.stringify([last.createdAt, last.id])) : null;
  res.json({ items: pageItems, total: items.length, nextCursor });
});

// ---- writer + state ----------------------------------------------------------
app.post("/api/items", (req, res) => {
  counter += 1;
  const name = req.body && typeof req.body.name === "string" && req.body.name ? req.body.name : "untitled";
  const item: Item = { id: `it-${counter}`, name, createdAt: Math.floor(Date.now() / 1000) * 1000 };
  items.push(item);
  res.status(201).json(item);
});

app.delete("/api/items/:id", (req, res) => {
  const i = items.findIndex((x) => x.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: "not found" });
  items.splice(i, 1);
  res.json({ ok: true, remaining: items.length });
});

app.get("/api/state", (_req, res) => {
  res.json({ count: items.length });
});

app.listen(PORT, () => {
  console.log(`demo-api listening on ${PORT}`);
});
