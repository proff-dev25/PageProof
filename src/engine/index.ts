/** PageProof engine — public surface. */
import { VERSION } from "./types.js";
import { runTarget, makeContext, type RunOptions } from "./runner.js";
import { registry, type Invariant } from "./invariants/index.js";

export { VERSION };
export { runTarget, makeContext, type RunOptions };
export { registry, type Invariant };
export * from "./types.js";
