import { readFile } from "node:fs/promises";
import { evaluateQuality, storeQualityEvaluation } from "../lib/quality-evaluation.js";

const [input, ...flags] = process.argv.slice(2);
if (!input || input.startsWith("--") || flags.length > 1 || (flags.length && flags[0] !== "--persist")) {
  console.error("Usage: node scripts/evaluate-models.mjs <fixture.json> [--persist]");
  process.exitCode = 1;
} else {
  try {
    const result = evaluateQuality(JSON.parse(await readFile(input, "utf8")));
    if (flags.includes("--persist")) {
      if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required to persist scores");
      const { pool } = await import("../lib/db.js");
      try {
        await storeQualityEvaluation(pool, result);
      } finally {
        await pool.end();
      }
    }
    console.log(JSON.stringify(result.report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
