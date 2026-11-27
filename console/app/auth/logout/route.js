import { NextResponse } from "next/server";
import { endAdminSession, sessionCookie } from "../../../lib/admin";
import { cookieOptions, isSameOriginPost, signInPath } from "../../../lib/auth-http";

export async function POST(request) {
  if (!isSameOriginPost(request)) return new Response("Forbidden", { status: 403 });
  try {
    await endAdminSession(request.cookies.get(sessionCookie)?.value);
  } catch {
    return new Response("Could not sign out. Try again.", { status: 503 });
  }
  const response = new NextResponse(null, {
    status: 303,
    headers: { Location: signInPath("/", null, true), "Cache-Control": "no-store" },
  });
  response.cookies.set(sessionCookie, "", { ...cookieOptions(request), maxAge: 0 });
  return response;
}
