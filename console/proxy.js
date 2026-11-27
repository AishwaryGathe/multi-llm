import { NextResponse } from "next/server";
import { isAdmin, sessionCookie } from "./lib/admin";
import { signInPath } from "./lib/auth-http";

export async function proxy(request) {
  const { pathname, search } = request.nextUrl;
  if (["/login", "/auth/login", "/auth/logout", "/icon.png"].includes(pathname))
    return NextResponse.next();
  try {
    if (await isAdmin(request.cookies.get(sessionCookie)?.value)) {
      const response = NextResponse.next();
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
  } catch {
    return new Response("Sign-in service is temporarily unavailable.", { status: 503 });
  }
  if (!["GET", "HEAD"].includes(request.method))
    return Response.json({ error: { message: "Your session expired. Sign in again." } }, { status: 401 });
  const response = NextResponse.redirect(new URL(signInPath(pathname + search), request.url));
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|v1/chat/completions$|v1/models(?:/.*)?$|v1/multi-llm/runs(?:/[^/]+(?:/(?:events|cancel))?)?$|v1/multi-llm/conversations(?:/[^/]+(?:/(?:messages|turns))?)?$).*)"],
};
