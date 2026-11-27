import { readFile } from "node:fs/promises";
import { pool } from "../lib/db.js";
import { saveMcpConnection } from "../lib/mcp-tools.js";

const [workspace, file, extra] = process.argv.slice(2);
try {
  if (!process.env.DATABASE_URL || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(workspace ?? "") ||
      !file || extra) throw new Error("Usage: node scripts/configure-mcp.mjs <workspace-id> <config.json>");
  const config = JSON.parse(await readFile(file, "utf8"));
  await saveMcpConnection(pool, workspace, config, process.env.MCP_CONNECTION_TOKEN);
  console.log("MCP connection saved");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
