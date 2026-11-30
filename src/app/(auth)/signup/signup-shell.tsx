"use client";

// The page around the public signup form (migration 088): a soft
// branded background, and beside the form (below it on phones) what the
// customer gets and what happens after signing up. Two versions: the
// free trial ("Prueba gratis 14 días") and a plan picked on the website
// ("Contratar plan"), which waits for its payment. Colors come from the
// theme tokens, so it works in light and dark mode.

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, Mail, MessageCircle } from "lucide-react";

import { CONTACT_EMAIL } from "@/lib/legal";
import { SALES_WHATSAPP } from "@/lib/plans/types";

const BENEFITS = ["agent", "official", "inbox", "agenda", "guide"] as const;

/** "18298059191" → "+1 829-805-9191". */
function formatPhone(digits: string): string {
  const m = digits.match(/^1(\d{3})(\d{3})(\d{4})$/);
  return m ? `+1 ${m[1]}-${m[2]}-${m[3]}` : `+${digits}`;
}

export function SignupBackdrop({ children }: { children: ReactNode }) {
  return (
    <div className="relative isolate min-h-dvh overflow-hidden bg-background">
      {/* Grid that fades out from the top. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10"
        style={{
          backgroundImage:
            "linear-gradient(to right, color-mix(in oklab, var(--border) 55%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklab, var(--border) 55%, transparent) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
          maskImage: "radial-gradient(ellipse 80% 60% at 50% 0%, black 30%, transparent 80%)",
          WebkitMaskImage: "radial-gradient(ellipse 80% 60% at 50% 0%, black 30%, transparent 80%)",
        }}
      />
      {/* Brand glows. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 left-1/2 -z-10 h-[32rem] w-[56rem] max-w-[160vw] -translate-x-1/2 rounded-full opacity-60 blur-3xl"
        style={{ background: "radial-gradient(closest-side, color-mix(in oklab, var(--primary) 35%, transparent), transparent)" }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-48 -left-32 -z-10 h-[28rem] w-[28rem] rounded-full opacity-40 blur-3xl"
        style={{ background: "radial-gradient(closest-side, color-mix(in oklab, var(--primary) 25%, transparent), transparent)" }}
      />
      {children}
    </div>
  );
}

export function SignupShell({
  paid,
  trialDays,
  children,
}: {
  /** A plan picked with "Contratar plan" (no free days). */
  paid: boolean;
  trialDays: number;
  children: ReactNode;
}) {
  const t = useTranslations("PublicSignup.shell");

  return (
    <SignupBackdrop>
      <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 pt-[max(4rem,env(safe-area-inset-top))] pb-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] lg:gap-14 lg:pt-20 lg:pb-16">
        {/* The form first on phones, on the right on wide screens. */}
        <div className="lg:order-2">{children}</div>

        <aside className="flex min-w-0 flex-col gap-6 lg:order-1 lg:pt-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {paid ? t("titlePaid") : t("titleTrial", { days: trialDays })}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground sm:text-base">
              {paid ? t("subtitlePaid") : t("subtitleTrial")}
            </p>
          </div>

          <ul className="flex flex-col gap-3">
            {BENEFITS.map((key) => (
              <li key={key} className="flex items-start gap-3 text-sm text-muted-foreground">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" />
                <span>
                  <strong className="font-semibold text-foreground">{t(`${key}Title`)}</strong>{" "}
                  {t(`${key}Body`)}
                </span>
              </li>
            ))}
          </ul>

          <div className="rounded-xl border border-primary/25 bg-primary/5 p-4 backdrop-blur-sm">
            <p className="text-sm font-semibold text-foreground">{t("afterTitle")}</p>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {paid ? t("afterPaid") : t("afterTrial", { days: trialDays })}
            </p>
          </div>

          <div className="flex flex-col gap-2 text-sm text-muted-foreground">
            <a
              href={`https://wa.me/${SALES_WHATSAPP}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-2 hover:text-foreground"
            >
              <MessageCircle className="size-4 text-primary" />
              {formatPhone(SALES_WHATSAPP)} · <span className="text-primary">WhatsApp</span>
            </a>
            <a href={`mailto:${CONTACT_EMAIL}`} className="inline-flex w-fit items-center gap-2 break-all hover:text-foreground">
              <Mail className="size-4 shrink-0 text-primary" />
              <span className="text-primary">{CONTACT_EMAIL}</span>
            </a>
          </div>
        </aside>
      </div>
    </SignupBackdrop>
  );
}
