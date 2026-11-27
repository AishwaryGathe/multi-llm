import { NextResponse } from "next/server";
import {
  createAdminSession, reserveLoginAttempt, sessionCookie, sessionSeconds, validAdminCredentials,
} from "../../../lib/admin";
import { cookieOptions, isSameOriginPost, loginFormData, returnPath, signInPath } from "../../../lib/auth-http";

function redirect(location) {
  return new NextResponse(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}

export async function POST(request) {
  if (!isSameOriginPost(request)) return new Response("Forbidden", { status: 403 });

  let destination = "/";
  try {
    const form = await loginFormData(request);
    if (!form) return redirect(signInPath(destination, "invalid"));
    destination = returnPath(form.get("next"));
    if (!process.env.ADMIN_PASSWORD) return redirect(signInPath(destination, "unavailable"));
    if (!await reserveLoginAttempt()) return redirect(signInPath(destination, "limited"));
    if (!validAdminCredentials(form.get("username"), form.get("password")))
      return redirect(signInPath(destination, "invalid"));

    const token = await createAdminSession(request.cookies.get(sessionCookie)?.value);
    const response = redirect(destination);
    response.cookies.set(sessionCookie, token, { ...cookieOptions(request), maxAge: sessionSeconds });
    return response;
  } catch {
    return redirect(signInPath(destination, "unavailable"));
  }
}
