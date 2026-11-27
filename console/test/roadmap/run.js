import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const directory = new URL("./", import.meta.url);
const [suite, ...extra] = process.argv.slice(2);
const files = readdirSync(directory).filter((name) =>
  suite ? name === suite + ".test.js" : name.endsWith(".test.js"));
if (extra.length || !files.length) {
  console.error("Usage: npm run test:roadmap -- [suite name]");
  process.exit(1);
}
const result = spawnSync(process.execPath, [
  "--test", ...files.map((file) => fileURLToPath(new URL(file, directory))),
], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
