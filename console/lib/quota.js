export function quotaError(message, retryAfter) {
  const delay =
    retryAfter &&
    (/^\d+$/.test(retryAfter)
      ? Number(retryAfter)
      : Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000));
  return Object.assign(new Error(message), {
    status: 503,
    quota: true,
    retrySeconds: Math.min(86400, Math.max(1, delay || 60)),
  });
}
