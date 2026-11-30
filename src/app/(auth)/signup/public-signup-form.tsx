"use client";

// Public trial signup (migration 088). Shown by /signup when Super admin
// → Registro has it open. Everything happens on the server
// (POST /api/auth/signup): rate limits, honeypot, Turnstile (only when
// its keys are set, i.e. siteKey isn't null), Supabase signup
// (confirmation email) and the plan picked on the website, as a trial
// until the payment gateway exists.

import { useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { CheckCircle, Sparkles } from "lucide-react";

import { LEGAL_OWNER, legalUrl } from "@/lib/legal";
import { BUSINESS_TYPES, type BusinessType } from "@/lib/accounts/business-types";
import type { SignupPlan } from "@/lib/accounts/signup-plans";
import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

const INPUT =
  "border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20";

const ERROR_KEY: Record<string, string> = {
  name_required: "errNameRequired",
  business_name_required: "errBusinessRequired",
  invalid_email: "errInvalidEmail",
  password_too_short: "errPasswordShort",
  weak_password: "errWeakPassword",
  terms_required: "errTerms",
  captcha_failed: "errCaptcha",
  signup_closed: "errClosed",
  email_rate_limited: "errEmailRateLimited",
};

function planPrice(plan: SignupPlan, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: plan.currency || "USD",
      maximumFractionDigits: Number.isInteger(Number(plan.price)) ? 0 : 2,
    }).format(Number(plan.price));
  } catch {
    return `${plan.currency} ${plan.price}`;
  }
}

export function PublicSignupForm({
  siteKey,
  trialDays,
  plans,
  initialPlanId,
  trialPlanId,
}: {
  siteKey: string | null;
  trialDays: number;
  plans: SignupPlan[];
  initialPlanId: string | null;
  /** The only plan with free trial days ("Prueba gratis"). */
  trialPlanId: string | null;
}) {
  const t = useTranslations("PublicSignup");
  const tType = useTranslations("BusinessTypes");
  const tAuth = useTranslations("AuthPages");
  const locale = useLocale();

  const [fullName, setFullName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [businessType, setBusinessType] = useState<BusinessType>("general");
  const [planId, setPlanId] = useState<string>(initialPlanId ?? "");
  const isTrial = !planId || planId === trialPlanId;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [accept, setAccept] = useState(false);
  const [website, setWebsite] = useState(""); // honeypot
  const [token, setToken] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password !== confirm) return setError(tAuth("passwordsMismatch"));
    if (password.length < 8) return setError(t("errPasswordShort"));
    if (!accept) return setError(t("errTerms"));
    if (siteKey && !token) return setError(t("errCaptchaPending"));

    setLoading(true);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: fullName,
          business_name: businessName,
          business_type: businessType,
          ...(planId ? { plan_id: planId } : {}),
          email,
          password,
          accept_terms: accept,
          captcha_token: token,
          website,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        confirm_email?: boolean;
        code?: string;
      };
      if (!res.ok) {
        setError(
          res.status === 429 && !body.code
            ? t("errRateLimited")
            : t(ERROR_KEY[body.code ?? ""] ?? "errGeneric"),
        );
        // A Turnstile token is single-use: get a fresh one.
        setCaptchaKey((k) => k + 1);
        setLoading(false);
        return;
      }
      if (body.confirm_email === false) {
        window.location.href = "/onboarding";
        return;
      }
      setSent(true);
    } catch {
      setError(t("errGeneric"));
      setCaptchaKey((k) => k + 1);
    }
    setLoading(false);
  };

  const shell = "flex min-h-dvh items-center justify-center bg-background px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]";

  if (sent) {
    return (
      <div className={shell}>
        <Card className="w-full max-w-sm border-border bg-card">
          <CardHeader className="items-center justify-items-center text-center">
            <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
              <CheckCircle className="h-6 w-6 text-primary" />
            </div>
            <CardTitle className="text-xl text-foreground">{tAuth("checkEmail")}</CardTitle>
            <CardDescription className="text-muted-foreground">
              {t("sent", { email })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="mb-4 text-center text-xs text-muted-foreground">{t("sentHint")}</p>
            <Link href="/login">
              <Button variant="outline" className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground">
                {tAuth("backToSignIn")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className={shell}>
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center justify-items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <Sparkles className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl text-foreground">{t("title")}</CardTitle>
          <CardDescription className="text-muted-foreground">
            {isTrial ? t("description", { days: trialDays }) : t("descriptionPaid")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            {error && (
              <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                {error}
              </div>
            )}

            {/* Honeypot: hidden from people, filled by bots. */}
            <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
              <label htmlFor="website">Website</label>
              <input
                id="website"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            {plans.length > 0 && (
              <div className="flex flex-col gap-2">
                <Label className="text-muted-foreground">{t("plan")}</Label>
                <Select value={planId} onValueChange={(v) => setPlanId(v ?? "")}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {plans.map((plan) => (
                      <SelectItem key={plan.id} value={plan.id}>
                        {plan.name} · {t(plan.billing_interval === "year" ? "perYear" : "perMonth", { price: planPrice(plan, locale) })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {isTrial ? t("planNote", { days: trialDays }) : t("planNotePaid")}
                </p>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="ps-name" className="text-muted-foreground">{tAuth("fullName")}</Label>
              <Input id="ps-name" value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={120} autoComplete="name" className={INPUT} />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="ps-business" className="text-muted-foreground">{t("businessName")}</Label>
              <Input id="ps-business" value={businessName} onChange={(e) => setBusinessName(e.target.value)} required maxLength={120} autoComplete="organization" className={INPUT} />
            </div>
            <div className="flex flex-col gap-2">
              <Label className="text-muted-foreground">{t("businessType")}</Label>
              <Select value={businessType} onValueChange={(v) => setBusinessType(v as BusinessType)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BUSINESS_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {tType(type)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="ps-email" className="text-muted-foreground">{tAuth("emailLabel")}</Label>
              <Input id="ps-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder={tAuth("emailPlaceholder")} className={INPUT} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label htmlFor="ps-password" className="text-muted-foreground">{tAuth("passwordLabel")}</Label>
                <Input id="ps-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" placeholder={tAuth("atLeast", { min: 8 })} className={INPUT} />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="ps-confirm" className="text-muted-foreground">{tAuth("confirmPassword")}</Label>
                <Input id="ps-confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" placeholder={tAuth("repeatPassword")} className={INPUT} />
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={accept}
                onChange={(e) => setAccept(e.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-[var(--primary)]"
              />
              <span>
                {tAuth.rich("acceptLegal", {
                  owner: LEGAL_OWNER,
                  terms: (chunks) => (
                    <a href={legalUrl("terms", locale)} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary/80">
                      {chunks}
                    </a>
                  ),
                  privacy: (chunks) => (
                    <a href={legalUrl("privacy", locale)} target="_blank" rel="noopener noreferrer" className="text-primary hover:text-primary/80">
                      {chunks}
                    </a>
                  ),
                })}
              </span>
            </label>

            {siteKey && (
              <TurnstileWidget
                siteKey={siteKey}
                onToken={setToken}
                resetKey={captchaKey}
                language={locale}
                onError={() => setError(t("errCaptchaLoad"))}
              />
            )}

            <Button
              type="submit"
              disabled={loading}
              className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? tAuth("creating") : t("submit", { days: trialDays })}
            </Button>
          </form>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            {tAuth("haveAccount")}{" "}
            <Link href="/login" className="text-primary hover:text-primary/80">
              {tAuth("signIn")}
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
