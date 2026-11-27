import catalog from "./nvidia-catalog.json" with { type: "json" };
export const chatModels = catalog.filter((model) => model.eligible);
export function eligibleNvidiaModels(settings) {
  if (settings.nvidia_mode === "single") return [settings.nvidia_model];
  return chatModels
    .map((m) => m.id)
    .filter(
      (id) =>
        settings.nvidia_mode === "all" ||
        settings.nvidia_selection.includes(id),
    );
}

export async function modelsForRequest(db, settings) {
  const ids = eligibleNvidiaModels(settings);
  if (settings.nvidia_mode === "single" || !ids.length) return ids;
  const {
    rows: [row],
  } = await db.query(
    "UPDATE inference_settings SET nvidia_cursor=nvidia_cursor+1 WHERE workspace_id=$2 RETURNING (nvidia_cursor-1)%$1::bigint AS offset",
    [ids.length, settings.workspace_id],
  );
  const start = Number(row.offset);
  return [...ids.slice(start), ...ids.slice(0, start)];
}
