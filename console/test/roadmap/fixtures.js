import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";

function docker(...args) {
  return execFileSync("docker", args, { encoding: "utf8", timeout: 120_000 }).trim();
}

export async function disposableDatabase(t, { through = Infinity } = {}) {
  const password = randomBytes(24).toString("hex");
  const name = "multi-llm-roadmap-" + randomBytes(8).toString("hex");
  const connections = [];
  t.after(async () => {
    try {
      await Promise.all(connections.map((connection) => connection.end()));
    } finally {
      const containers = docker("ps", "-aq", "--filter", "name=^/" + name + "$");
      if (containers) docker("rm", "-fv", containers);
    }
  });
  docker("run", "-d", "--name", name, "-e", "POSTGRES_PASSWORD=" + password,
    "-p", "127.0.0.1::5432", "postgres:17-alpine");
  const port = docker("port", name, "5432/tcp").split(":").at(-1);
  const url = "postgres://postgres:" + password + "@127.0.0.1:" + port + "/postgres";
  const deadline = Date.now() + 30_000;
  let db;
  for (;;) {
    db = new Client({ connectionString: url, connectionTimeoutMillis: 1000 });
    try {
      await db.connect();
      break;
    } catch (error) {
      await db.end();
      if (Date.now() >= deadline) throw error;
      await setTimeout(250);
    }
  }
  connections.push(db);

  await applyMigrations(db, { through });
  return { db, url, closeWithDatabase: (connection) => connections.push(connection) };
}

export async function applyMigrations(db, { after = 0, through = Infinity } = {}) {
  const directory = new URL("../../db/", import.meta.url);
  const migrations = (await readdir(directory))
    .filter((name) => {
      const version = Number(name.slice(0, 2));
      return /^\d{2}-.*\.sql$/.test(name) && version > after && version <= through;
    })
    .sort();
  if (after === 0) migrations.unshift("schema.sql");
  for (const file of migrations) {
    await db.query(await readFile(new URL(file, directory), "utf8"));
  }
}

export async function stubProvider(t, reply) {
  const requests = [];
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      requests.push({ method: request.method, authorization: request.headers.authorization, body });
      reply(body, response);
    } catch {
      response.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  await once(server, "listening");
  return { requests, url: "http://127.0.0.1:" + server.address().port };
}

export async function importRoute(path) {
  // Next resolves extensionless relative imports in route handlers.
  const appDirectory = new URL("../../app/", import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(appDirectory) &&
          specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(specifier + ".js", context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return await import(new URL(path, appDirectory));
  } finally {
    hooks.deregister();
  }
}
