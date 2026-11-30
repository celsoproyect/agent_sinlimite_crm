// ============================================================
// Invite signup with a single "signup slot" (migration 091).
//
// The invite link is the proof that lets /api/invitations/[token]/signup
// create a login that is already confirmed. Invites carry no email, so
// without a limit one leaked link could mint any number of confirmed
// logins for arbitrary addresses. Migration 091 adds
// `account_invitations.signup_user_id/signup_email/signup_at`: the first
// signup claims the slot (conditional update, `signup_user_id IS NULL`),
// and the link then only answers for that same email (so the invitee can
// retry after a failed sign-in step). A lost race deletes the login it
// just created.
//
// Before 091 the columns are missing (42703): the old behaviour stays,
// with a warning in the log.
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

import { discardUser } from "@/lib/accounts/provision";

export interface InviteSignupInput {
  tokenHash: string;
  email: string;
  password: string;
  fullName: string;
  now?: Date;
}

export interface InviteSignupResult {
  status: number;
  body: { ok: true; existing?: boolean } | { error: string };
}

interface InviteRow {
  id: string;
  signup_user_id?: string | null;
  signup_email?: string | null;
}

const SLOT_COLUMNS = "id, signup_user_id, signup_email";

function isMissingColumn(error: { code?: string } | null | undefined): boolean {
  return error?.code === "42703" || error?.code === "PGRST204";
}

async function loadInvite(
  admin: SupabaseClient,
  tokenHash: string,
  now: Date,
): Promise<{ invite: InviteRow | null; slots: boolean } | { error: unknown }> {
  const query = (columns: string) =>
    admin
      .from("account_invitations")
      .select(columns)
      .eq("token_hash", tokenHash)
      .is("accepted_at", null)
      .gt("expires_at", now.toISOString())
      .maybeSingle();

  const withSlot = await query(SLOT_COLUMNS);
  if (!withSlot.error) {
    return { invite: (withSlot.data as InviteRow | null) ?? null, slots: true };
  }
  if (!isMissingColumn(withSlot.error)) return { error: withSlot.error };

  console.warn("[invite signup] migration 091 not applied: invite signup slot not enforced");
  const basic = await query("id");
  if (basic.error) return { error: basic.error };
  return { invite: (basic.data as InviteRow | null) ?? null, slots: false };
}

export async function inviteSignup(
  admin: SupabaseClient,
  input: InviteSignupInput,
): Promise<InviteSignupResult> {
  const now = input.now ?? new Date();
  const email = input.email.trim().toLowerCase();

  const loaded = await loadInvite(admin, input.tokenHash, now);
  if ("error" in loaded) {
    console.error("[invite signup] lookup error:", loaded.error);
    return { status: 500, body: { error: "server_error" } };
  }
  const { invite, slots } = loaded;
  if (!invite) return { status: 404, body: { error: "invite_invalid" } };

  // The slot is taken: only the same email may go on (a retry after the
  // sign-in step failed). The client then signs in with its password,
  // which fails cleanly if it isn't that user's.
  if (slots && invite.signup_user_id) {
    if ((invite.signup_email ?? "").toLowerCase() === email) {
      return { status: 200, body: { ok: true, existing: true } };
    }
    return { status: 409, body: { error: "invite_signup_used" } };
  }

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password: input.password,
    email_confirm: true,
    user_metadata: { full_name: input.fullName },
  });
  if (error || !created?.user) {
    const exists =
      error?.code === "email_exists" || /already/i.test(error?.message ?? "");
    if (!exists) console.error("[invite signup] createUser error:", error);
    return {
      status: exists ? 409 : 500,
      body: { error: exists ? "email_exists" : "server_error" },
    };
  }
  if (!slots) return { status: 201, body: { ok: true } };

  const { data: claimed, error: claimError } = await admin
    .from("account_invitations")
    .update({
      signup_user_id: created.user.id,
      signup_email: email,
      signup_at: now.toISOString(),
    })
    .eq("id", invite.id)
    .is("signup_user_id", null)
    .select("id");
  if (claimError && isMissingColumn(claimError)) {
    // The column vanished between the two queries; keep the login.
    return { status: 201, body: { ok: true } };
  }
  if (claimError || !claimed || claimed.length === 0) {
    if (claimError) console.error("[invite signup] slot claim error:", claimError);
    await discardUser(admin, created.user.id);
    return claimError
      ? { status: 500, body: { error: "server_error" } }
      : { status: 409, body: { error: "invite_signup_used" } };
  }
  return { status: 201, body: { ok: true } };
}
