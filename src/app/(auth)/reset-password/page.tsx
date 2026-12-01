"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { authErrorMessage } from "../auth-error-message";
import { createClient } from "@/lib/supabase/client";
import { parseRecoveryLink } from "@/lib/auth/recovery-link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { KeyRound, Loader2, TriangleAlert } from "lucide-react";

const MIN_PASSWORD = 8;

type Phase = "checking" | "ready" | "expired" | "invalid";

// The recovery link can arrive as a session in the URL fragment (implicit
// flow, any browser), a ?token_hash (custom Supabase template), an error,
// or nothing (older PKCE emails already exchanged by /auth/callback, which
// left the session in cookies). See src/lib/auth/recovery-link.ts.
export default function ResetPasswordPage() {
  const t = useTranslations("AuthPages");
  const tErr = useTranslations("AuthErrors");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState<Phase>("checking");
  const tokenHash = useRef<string | null>(null);
  // Read the link once per page load: the URL is cleaned right after, and a
  // second effect run (Strict Mode) must reuse the same answer.
  const checked = useRef<Promise<Phase> | null>(null);
  const supabase = createClient();

  useEffect(() => {
    let cancelled = false;
    if (!checked.current) {
      const link = parseRecoveryLink(window.location.hash, window.location.search);
      // Never leave tokens in the address bar or the history.
      if (window.location.hash || window.location.search) {
        window.history.replaceState(window.history.state, "", window.location.pathname);
      }
      checked.current = (async (): Promise<Phase> => {
        if (link.kind === "error") return link.reason;
        if (link.kind === "token_hash") {
          tokenHash.current = link.tokenHash;
          return "ready";
        }
        if (link.kind === "tokens") {
          const { error } = await supabase.auth.setSession({
            access_token: link.accessToken,
            refresh_token: link.refreshToken,
          });
          return error ? "expired" : "ready";
        }
        const { data } = await supabase.auth.getSession();
        return data.session ? "ready" : "invalid";
      })();
    }
    void checked.current.then((next) => {
      if (!cancelled) setPhase(next);
    });
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < MIN_PASSWORD) {
      setError(t("passwordMin", { min: MIN_PASSWORD }));
      return;
    }
    if (password !== confirmPassword) {
      setError(t("passwordsMismatch"));
      return;
    }

    setLoading(true);

    // A ?token_hash link is verified only now, so a mail scanner that opened
    // it beforehand didn't use it up.
    if (tokenHash.current) {
      const { error } = await supabase.auth.verifyOtp({
        token_hash: tokenHash.current,
        type: "recovery",
      });
      if (error) {
        setLoading(false);
        setPhase("expired");
        return;
      }
      tokenHash.current = null;
    }

    const { error } = await supabase.auth.updateUser({ password });

    if (error) {
      setError(authErrorMessage(error, tErr));
      setLoading(false);
      return;
    }

    // Full-page navigation so the dashboard's middleware check sees
    // the session cookie set by setSession/verifyOtp/updateUser,
    // same reasoning as the /login redirect.
    window.location.href = "/dashboard";
  };

  const shell = (children: React.ReactNode) => (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <Card className="w-full max-w-sm border-border bg-card">{children}</Card>
    </div>
  );

  if (phase === "checking") {
    return shell(
      <CardContent className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground" aria-live="polite">
        <Loader2 className="h-4 w-4 animate-spin" /> {t("resetChecking")}
      </CardContent>,
    );
  }

  if (phase === "expired" || phase === "invalid") {
    return shell(
      <>
        <CardHeader className="items-center justify-items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/10">
            <TriangleAlert className="h-6 w-6 text-amber-600" />
          </div>
          <CardTitle className="text-xl text-foreground">{t("resetLinkTitle")}</CardTitle>
          <CardDescription className="text-muted-foreground">
            {phase === "expired" ? t("resetLinkExpired") : t("resetLinkInvalid")}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Link href="/forgot-password">
            <Button className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90">
              {t("requestNewLink")}
            </Button>
          </Link>
          <Link href="/login">
            <Button
              variant="outline"
              className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {t("backToSignIn")}
            </Button>
          </Link>
        </CardContent>
      </>,
    );
  }

  return shell(
    <>
      <CardHeader className="items-center justify-items-center text-center">
        <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
          <KeyRound className="h-6 w-6 text-primary" />
        </div>
        <CardTitle className="text-xl text-foreground">
          {t("resetTitle")}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {t("resetDesc")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleReset} className="flex flex-col gap-4">
          {error && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
              {error}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <Label htmlFor="password" className="text-muted-foreground">
              {t("newPassword")}
            </Label>
            <Input
              id="password"
              type="password"
              placeholder={t("atLeast", { min: MIN_PASSWORD })}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              minLength={MIN_PASSWORD}
              required
              className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label
              htmlFor="confirmPassword"
              className="text-muted-foreground"
            >
              {t("confirmNewPassword")}
            </Label>
            <Input
              id="confirmPassword"
              type="password"
              placeholder={t("repeatPassword")}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              minLength={MIN_PASSWORD}
              required
              className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
            />
          </div>

          <Button
            type="submit"
            disabled={loading}
            className="mt-2 h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {loading ? t("saving") : t("saveNew")}
          </Button>
        </form>
      </CardContent>
    </>,
  );
}
