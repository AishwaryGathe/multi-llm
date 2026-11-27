export function returnPath(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") ||
      /[\\\u0000-\u0020\u007f]/.test(value) || value.length > 1500) return "/";
  const base = "https://multi-llm.invalid";
  const url = new URL(value, base);
  if (url.origin !== base || /^\/(?:\/|%2f|%5c)/i.test(url.pathname) || url.pathname === "/login" || url.pathname.startsWith("/auth/")) return "/";
  return url.pathname + url.search;
}

export function signInPath(next, error, signedOut = false) {
  const query = new URLSearchParams();
  const destination = returnPath(next);
  if (destination !== "/") query.set("next", destination);
  if (error) query.set("error", error);
  if (signedOut) query.set("signed_out", "1");
  return "/login" + (query.size ? "?" + query : "");
}

export function isSameOriginPost(request) {
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin") return true;
  if (site && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const url = new URL(request.url);
    const from = new URL(origin);
    return from.origin === url.origin ||
      (from.host === request.headers.get("host") &&
        ["http:", "https:"].includes(from.protocol) &&
        from.protocol === (request.headers.get("x-forwarded-proto") === "https" ? "https:" : url.protocol));
  } catch {
    return false;
  }
}

export function cookieOptions(request) {
  const url = new URL(request.url);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: !loopback || url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https",
    path: "/",
  };
}

export async function loginFormData(request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded")
    return null;
  const buffers = [];
  let bytes = 0;
  for await (const chunk of request.body ?? []) {
    bytes += chunk.length;
    if (bytes > 4096) return null;
    buffers.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(buffers).toString("utf8"));
}
