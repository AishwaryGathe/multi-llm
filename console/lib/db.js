import { Pool } from "pg";
import { createHash } from "node:crypto";

export const pool = (globalThis.gemmaPool ??= new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
}));
export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
