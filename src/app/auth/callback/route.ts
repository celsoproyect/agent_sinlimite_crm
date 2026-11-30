import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Receives the redirect from Supabase's PKCE email links (password
// recovery, invite, etc.). Exchanges the `code` for a session cookie
// server-side, then forwards to `next` (defaulting to /dashboard).
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Only same-site paths: "//evil.com" or "https://…" would leave the app.
  const rawNext = searchParams.get("next") ?? "/dashboard";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/dashboard";

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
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
