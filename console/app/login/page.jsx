import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ArrowRight, Network } from "lucide-react";
import BrandMark from "../brand-mark";
import PasswordField from "./password-field";
import { isAdmin, sessionCookie } from "../../lib/admin";
import { returnPath } from "../../lib/auth-http";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const messages = {
  invalid: "The username or password is incorrect.",
  limited: "Too many sign-in attempts. Try again in a few minutes.",
  unavailable: "Sign-in is temporarily unavailable. Try again shortly.",
};

export default async function Login({ searchParams }) {
  const params = await searchParams;
  const next = returnPath(params.next);
  const token = (await cookies()).get(sessionCookie)?.value;
  const signedIn = await isAdmin(token).catch(() => false);
  if (signedIn) redirect(next);
  const error = typeof params.error === "string" && Object.hasOwn(messages, params.error)
    ? messages[params.error] : null;

  return (
    <main className="login-page">
      <section className="login-shell" aria-labelledby="sign-in-title">
        <div className="login-main">
          <div className="login-brand"><BrandMark size={36} /><strong>Multi-LLM</strong></div>
          <h1 id="sign-in-title">Sign in</h1>
          <p>Use your admin credentials to open the Multi-LLM workspace.</p>
          {error && <div className="login-notice" id="login-notice" role="alert">{error}</div>}
          {!error && params.signed_out === "1" && (
            <div className="login-notice" role="status">You’ve signed out.</div>
          )}
          <form action="/auth/login" method="post" className="login-form">
            <input type="hidden" name="next" value={next} />
            <div className="login-field">
              <label htmlFor="login-username">Username</label>
              <input id="login-username" name="username" autoComplete="username"
                autoCapitalize="none" spellCheck={false} required maxLength={128}
                aria-invalid={params.error === "invalid" || undefined} />
            </div>
            <PasswordField invalid={params.error === "invalid"} />
            <button className="primary login-submit" type="submit">
              Sign in <ArrowRight size={17} aria-hidden="true" />
            </button>
          </form>
        </div>
        <div className="login-context">
          <Network size={28} aria-hidden="true" />
          <div>
            <h2>One API.<br />Multiple providers.</h2>
            <p>Manage model routing, product API keys, and usage from one workspace.</p>
          </div>
        </div>
      </section>
    </main>
  );
}
