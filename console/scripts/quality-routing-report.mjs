import { pool } from "../lib/db.js";
import { evaluateQualityRouting, qualityScoreRows, qualityTaskClasses } from "../lib/quality-routing.js";

const [runId, taskClass, ...deploymentIds] = process.argv.slice(2);
try {
  if (!process.env.DATABASE_URL || !/^[a-f0-9]{64}$/.test(runId ?? "") ||
      !qualityTaskClasses.includes(taskClass) || deploymentIds.length < 2 ||
      new Set(deploymentIds).size !== deploymentIds.length) {
    throw new Error("Usage: DATABASE_URL=... node scripts/quality-routing-report.mjs <run-id> <task-class> <baseline-id> <candidate-id> [...]");
  }
  const rows = await qualityScoreRows(pool, runId, taskClass);
  console.log(JSON.stringify({
    run_id: runId, task_class: taskClass, ...evaluateQualityRouting(deploymentIds, rows),
  }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
