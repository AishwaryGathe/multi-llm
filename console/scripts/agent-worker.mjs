import { setTimeout } from "node:timers/promises";
import { pool } from "../lib/db.js";
import { workAgentRun } from "../lib/agent-runs.js";

const watch = process.argv.length === 3 && process.argv[2] === "--watch";
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; });
try {
  if (!process.env.DATABASE_URL || (process.argv.length > 2 && !watch))
    throw new Error("Usage: DATABASE_URL=... node scripts/agent-worker.mjs [--watch]");
  do {
    const worked = await workAgentRun(pool);
    if (!watch) console.log(JSON.stringify({ worked }));
    else if (!worked && !stopping) await setTimeout(1000);
  } while (watch && !stopping);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
