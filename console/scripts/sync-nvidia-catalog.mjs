// Refresh the bundled catalog from NVIDIA Build and the hosted API's model IDs.
import { writeFile } from "node:fs/promises";
import { decryptProviderKey, storedProviderKeys } from "../lib/provider-credentials.js";
export function parsePage(html) {
  for (const match of html.matchAll(
    /self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g,
  )) {
    const payload = JSON.parse(match[1]);
    if (!payload.includes('"resultPageTotal"')) continue;
    let page;
    JSON.parse(payload.slice(payload.indexOf(":") + 1), (_, value) => {
      if (
        value?.resultPageTotal &&
        value.results?.some((g) => g.groupValue === "ENDPOINT")
      )
        page = value;
      return value;
    });
    if (page) return page;
  }
  throw new Error("NVIDIA catalog page format unavailable");
}
export function catalog(resources, ids) {
  const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9/]/g, "");
  return resources
    .map((r) => {
      const labels = Object.fromEntries(r.labels.map((l) => [l.key, l.values]));
      if (!labels.nimType?.includes("Free Endpoint"))
        throw new Error("Unexpected catalog filter");
      const publisher = labels.publisher?.[0];
      const slug = publisher + "/" + r.name;
      const apiId = ids.find((id) => normalize(id) === normalize(slug));
      const chat = [
        ...(labels.general || []),
        ...(labels.playgroundType || []),
      ].some((t) => t.toLowerCase() === "chat");
      const specialist = (labels.general || []).some((t) =>
        /calibration/i.test(t),
      );
      return {
        id: apiId || slug,
        name: r.displayName,
        eligible: !!apiId && chat && !specialist,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}
if (
  process.argv[1] &&
  import.meta.url ===
    (await import("node:url")).pathToFileURL(process.argv[1]).href
) {
  const { pool } = await import("../lib/db.js");
  const keys = await storedProviderKeys(pool).finally(() => pool.end());
  const envelope = keys.get("nvidia");
  if (!envelope) throw new Error("Save an NVIDIA API key on the Providers page first.");
  const response = await fetch("https://integrate.api.nvidia.com/v1/models", {
    headers: { Authorization: "Bearer " + decryptProviderKey("nvidia", envelope) },
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  });
  if (!response.ok)
    throw new Error("Model discovery returned " + response.status);
  const ids = (await response.json()).data.map((m) => m.id);
  const rows = new Map();
  let pages = 1,
    total = 0;
  for (let n = 1; n <= pages; n++) {
    let page;
    for (const filter of [
      "nimType%3Anim_type_preview",
      "nimType:nim_type_preview",
    ]) {
      const r = await fetch(
        "https://build.nvidia.com/models?filters=" + filter + "&page=" + n,
        { signal: AbortSignal.timeout(30000) },
      );
      if (r.status !== 200) continue;
      try {
        page = parsePage(await r.text());
        break;
      } catch {}
    }
    if (!page) throw new Error("Could not load catalog page " + n);
    pages = page.resultPageTotal;
    total = page.resultTotal;
    for (const r of page.results.find((g) => g.groupValue === "ENDPOINT")
      .resources)
      rows.set(r.resourceId, r);
  }
  if (rows.size !== total || !total) throw new Error("Incomplete catalog");
  await writeFile(
    new URL("../lib/nvidia-catalog.json", import.meta.url),
    JSON.stringify(catalog([...rows.values()], ids), null, 2) + "\n",
  );
}
