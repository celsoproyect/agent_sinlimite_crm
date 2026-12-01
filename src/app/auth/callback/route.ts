import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { publicBaseUrl } from "@/lib/accounts/base-url";
import { callbackRecoveryError } from "@/lib/auth/recovery-link";

// Receives the redirect from Supabase's email links (password recovery,
// invite, signup confirmation). A PKCE `code` is exchanged for a session
// cookie server-side, then the browser goes on to `next` (default
// /dashboard).
//
// Password recovery (`next` = /reset-password) always ends on that page,
// which explains what went wrong instead of dropping the person on /login:
//   - implicit-flow emails (forgot-password page) arrive with no code and
//     the session in the URL fragment; the redirect keeps the fragment, so
//     /reset-password picks it up;
//   - a code that can't be exchanged (opened in another browser, an older
//     email, already used) or Supabase's own error → ?error=expired|link.
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  // The public URL, never the request's own origin: behind Dokploy's proxy
  // that is the container's address (https://0.0.0.0:3000).
  const origin = publicBaseUrl(request);
  const code = searchParams.get("code");
  // Only same-site paths: "//evil.com" or "https://…" would leave the app.
  const rawNext = searchParams.get("next") ?? "/dashboard";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/dashboard";
  const recovery = next === "/reset-password" || next.startsWith("/reset-password?");
  const linkError = searchParams.get("error_code") ?? searchParams.get("error");

  let exchangeCode: string | null = null;
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
    exchangeCode = (error as { code?: string }).code ?? null;
    console.warn("[auth callback] code exchange failed:", exchangeCode ?? error.message, recovery ? "(recovery)" : "");
  }

  if (recovery) {
    if (!code && !linkError) {
      // Implicit flow: the tokens travel in the fragment, which the browser
      // carries over to this redirect.
      return NextResponse.redirect(`${origin}/reset-password`);
    }
    return NextResponse.redirect(
      `${origin}/reset-password?error=${callbackRecoveryError(linkError, exchangeCode)}`,
    );
  }

  // A signup confirmation opened in another browser or device: Supabase
  // already confirmed the email before redirecting here, only the session
  // can't be made without this browser's PKCE verifier. Ask them to sign in.
  if (searchParams.get("from") === "signup") {
    return NextResponse.redirect(`${origin}/login?confirmed=1`);
  }

  return NextResponse.redirect(
    `${origin}/login?error=auth_callback_failed`,
  );
}
