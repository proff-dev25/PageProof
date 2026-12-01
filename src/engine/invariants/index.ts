/** Invariant registry — the ordered battery PageProof runs against each endpoint. */
import type { InvariantResult, RunContext } from "../types.js";
import { runCompleteness } from "./completeness.js";
import { runCursorSoundness } from "./cursorSoundness.js";
import { runBoundaries } from "./boundaries.js";
import { runTotals } from "./totals.js";
import { runStability } from "./stability.js";

export interface Invariant {
  name: string;
  description: string;
  run(ctx: RunContext): Promise<InvariantResult>;
}

/**
 * Order matters: stability mutates the target, so it always runs last.
 */
export const registry: Invariant[] = [
  {
    name: "completeness",
    description: "Full mutation-free walk: no duplicate rows, nothing skipped versus a second independent walk.",
    run: runCompleteness,
  },
  {
    name: "cursorSoundness",
    description: "Same cursor replayed must return the identical window; offset page-repeat documents drift under one insert.",
    run: runCursorSoundness,
  },
  {
    name: "boundaries",
    description: "Negative page, zero/negative/huge limits and garbage cursors must 4xx — never 500, never silent data.",
    run: runBoundaries,
  },
  {
    name: "totals",
    description: "The reported total matches the number of rows actually walked.",
    run: runTotals,
  },
  {
    name: "stability",
    description: "Reader pages while a writer inserts concurrently: no duplicated rows, no lost pre-existing rows.",
    run: runStability,
  },
];
