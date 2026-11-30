// ============================================================
// POST /api/invitations/[token]/signup — create the invitee's login.
//
// Signup is invite-only, and the invite link itself (shared privately
// by an admin) is the proof we need, so the user is created already
// confirmed. That skips Supabase's confirmation email, which the
// project's default mailer only delivers to the Supabase team's own
// addresses (and at 2/hour), so invitees never received it.
//
// The client then signs in with the same password and lands on
// /join/<token> to accept.
//
// Each link creates at most one login (migration 091): the first signup
// claims the invite's signup slot, and afterwards the link only answers
// for that same email (a retry), 409 `invite_signup_used` otherwise.
// ============================================================

import { NextResponse } from "next/server";

import { hashInviteToken } from "@/lib/auth/invitations";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { inviteSignup } from "./signup-slot";
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";
import { clientIp } from "@/lib/client-ip";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const limit = checkRateLimit(`inviteSignup:${clientIp(request)}`, RATE_LIMITS.invitationRedeem);
  if (!limit.success) return rateLimitResponse(limit);

  const { token } = await params;
  const body = (await request.json().catch(() => null)) as
    | { email?: unknown; password?: unknown; full_name?: unknown }
    | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const fullName = typeof body?.full_name === "string" ? body.full_name.trim().slice(0, 120) : "";

  if (!EMAIL_RE.test(email)) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  if (password.length < 6) {
    return NextResponse.json({ error: "weak_password" }, { status: 400 });
  }

  // One signup per invite link (migration 091, see ./signup-slot.ts).
  const result = await inviteSignup(supabaseAdmin(), {
    tokenHash: hashInviteToken(token ?? ""),
    email,
    password,
    fullName,
  });
  return NextResponse.json(result.body, { status: result.status });
}
