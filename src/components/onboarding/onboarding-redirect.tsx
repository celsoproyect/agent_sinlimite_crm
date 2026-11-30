"use client";

// Sends a new customer's owner/admin from /dashboard to the start wizard
// (/onboarding) until they finish or skip it (migration 088, module
// `onboarding`). Headless. Super admins are never redirected, and before
// 088 the API reports the wizard as completed, so nothing changes there.
// A login whose temporary password must change (app_metadata flag, set
// by the server; see src/lib/accounts/password-flag.ts) keeps being sent
// there even after the wizard was skipped, until the password changes.

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

import { useAuth } from "@/hooks/use-auth";
import { isModuleEnabled } from "@/lib/modules";

const DONE_KEY = "onboarding-done";

function readDone(accountId: string): boolean {
  try {
    return sessionStorage.getItem(DONE_KEY) === accountId;
  } catch {
    return false;
  }
}

function writeDone(accountId: string) {
  try {
    sessionStorage.setItem(DONE_KEY, accountId);
  } catch {
    /* storage blocked */
  }
}

export function OnboardingRedirect() {
  const pathname = usePathname();
  const router = useRouter();
  const { accountId, account, canManageMembers, isSuperAdmin, profileLoading } = useAuth();
  const moduleOn = isModuleEnabled(account?.enabled_modules, "onboarding");

  useEffect(() => {
    if (pathname !== "/dashboard" || profileLoading) return;
    if (!accountId || !canManageMembers || isSuperAdmin || !moduleOn) return;
    if (readDone(accountId)) return;
    let cancelled = false;
    fetch("/api/onboarding", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { completed?: boolean; password_change_enforced?: boolean } | null) => {
        if (cancelled || !data) return;
        if (data.completed && !data.password_change_enforced) writeDone(accountId);
        else router.replace("/onboarding");
      })
      .catch(() => {
        /* best-effort: stay on the dashboard */
      });
    return () => {
      cancelled = true;
    };
  }, [pathname, profileLoading, accountId, canManageMembers, isSuperAdmin, moduleOn, router]);

  return null;
}
