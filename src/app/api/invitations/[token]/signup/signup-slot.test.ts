import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/lib/accounts/provision", () => ({ discardUser: vi.fn(async () => {}) }));

import { discardUser } from "@/lib/accounts/provision";
import { inviteSignup } from "./signup-slot";

interface Invite {
  id: string;
  signup_user_id: string | null;
  signup_email: string | null;
}

/** Minimal fake of the admin client: one invite row, auth.createUser. */
function fakeAdmin(opts: {
  invite: Invite | null;
  migrated?: boolean;
  createError?: { code?: string; message: string };
  stealSlot?: boolean;
}) {
  const row = opts.invite ? { ...opts.invite } : null;
  const created: string[] = [];
  let n = 0;

  const from = () => {
    const state: { op: "select" | "update"; columns?: string; patch?: Partial<Invite>; nullGuard?: boolean } = {
      op: "select",
    };
    const chain = {
      select(columns: string) {
        if (state.op === "select") state.columns = columns;
        return chain;
      },
      update(patch: Partial<Invite>) {
        state.op = "update";
        state.patch = patch;
        return chain;
      },
      eq() {
        return chain;
      },
      gt() {
        return chain;
      },
      is(column: string) {
        if (column === "signup_user_id") state.nullGuard = true;
        return chain;
      },
      async maybeSingle() {
        if (!opts.migrated && state.columns?.includes("signup_user_id")) {
          return { data: null, error: { code: "42703", message: "column does not exist" } };
        }
        return { data: row, error: null };
      },
      then(resolve: (v: unknown) => void) {
        // update(...).eq().is().select() awaited
        if (opts.stealSlot && row) row.signup_user_id = "someone-else";
        if (row && state.nullGuard && row.signup_user_id === null) {
          Object.assign(row, state.patch);
          resolve({ data: [{ id: row.id }], error: null });
        } else {
          resolve({ data: [], error: null });
        }
      },
    };
    return chain;
  };

  const admin = {
    from,
    auth: {
      admin: {
        createUser: vi.fn(async ({ email }: { email: string }) => {
          if (opts.createError) return { data: { user: null }, error: opts.createError };
          const id = `user-${++n}`;
          created.push(email);
          return { data: { user: { id, email } }, error: null };
        }),
      },
    },
  };
  return { admin: admin as unknown as SupabaseClient, row, created, createUser: admin.auth.admin.createUser };
}

const base = { tokenHash: "h", password: "secret123", fullName: "Ana" };
const freshInvite = (): Invite => ({ id: "inv-1", signup_user_id: null, signup_email: null });

describe("inviteSignup", () => {
  beforeEach(() => vi.mocked(discardUser).mockClear());

  it("rejects an unknown or used invite", async () => {
    const { admin } = fakeAdmin({ invite: null, migrated: true });
    const res = await inviteSignup(admin, { ...base, email: "a@x.com" });
    expect(res).toEqual({ status: 404, body: { error: "invite_invalid" } });
  });

  it("creates the first login and claims the slot", async () => {
    const f = fakeAdmin({ invite: freshInvite(), migrated: true });
    const res = await inviteSignup(f.admin, { ...base, email: "Ana@X.com " });
    expect(res.status).toBe(201);
    expect(f.row?.signup_user_id).toBe("user-1");
    expect(f.row?.signup_email).toBe("ana@x.com");
  });

  it("refuses a second, different email on the same link", async () => {
    const f = fakeAdmin({ invite: freshInvite(), migrated: true });
    await inviteSignup(f.admin, { ...base, email: "ana@x.com" });
    const res = await inviteSignup(f.admin, { ...base, email: "eve@x.com" });
    expect(res).toEqual({ status: 409, body: { error: "invite_signup_used" } });
    expect(f.createUser).toHaveBeenCalledTimes(1);
  });

  it("lets the same email retry without creating another login", async () => {
    const f = fakeAdmin({ invite: freshInvite(), migrated: true });
    await inviteSignup(f.admin, { ...base, email: "ana@x.com" });
    const res = await inviteSignup(f.admin, { ...base, email: "ANA@x.com" });
    expect(res).toEqual({ status: 200, body: { ok: true, existing: true } });
    expect(f.createUser).toHaveBeenCalledTimes(1);
  });

  it("deletes the login it created when it loses the race for the slot", async () => {
    const f = fakeAdmin({ invite: freshInvite(), migrated: true, stealSlot: true });
    const res = await inviteSignup(f.admin, { ...base, email: "ana@x.com" });
    expect(res).toEqual({ status: 409, body: { error: "invite_signup_used" } });
    expect(discardUser).toHaveBeenCalledWith(f.admin, "user-1");
  });

  it("keeps the old behaviour before migration 091", async () => {
    const f = fakeAdmin({ invite: freshInvite(), migrated: false });
    const a = await inviteSignup(f.admin, { ...base, email: "ana@x.com" });
    const b = await inviteSignup(f.admin, { ...base, email: "eve@x.com" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
  });

  it("maps an existing email to 409 email_exists", async () => {
    const f = fakeAdmin({
      invite: freshInvite(),
      migrated: true,
      createError: { code: "email_exists", message: "already registered" },
    });
    const res = await inviteSignup(f.admin, { ...base, email: "ana@x.com" });
    expect(res).toEqual({ status: 409, body: { error: "email_exists" } });
  });
});
