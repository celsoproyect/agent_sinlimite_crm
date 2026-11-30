"use client";

// Start wizard for a new customer (migration 088, module `onboarding`).
// The dashboard sends owners/admins here until it's finished or skipped
// (OnboardingRedirect). Each step saves on its own, so leaving halfway
// keeps what was done; "Saltar" marks it finished.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Building2,
  CalendarClock,
  Check,
  KeyRound,
  Loader2,
  MessageCircle,
  PartyPopper,
  UsersRound,
} from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import { isModuleEnabled } from "@/lib/modules";
import { BUSINESS_TYPES, type BusinessType } from "@/lib/accounts/business-types";
import { passwordChangeFlag } from "@/lib/accounts/password-flag";
import { ONBOARDING_TONES, type OnboardingTone } from "@/lib/onboarding/prompt";
import { WhatsAppEmbeddedSignup } from "@/components/channels/whatsapp-embedded-signup";
import { BusinessHoursSettings } from "@/components/agenda/business-hours-settings";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface Status {
  migrated: boolean;
  enabled: boolean;
  completed: boolean;
  business_name: string;
  business_type: BusinessType | null;
  has_plan: boolean;
  whatsapp_connected: boolean;
  embedded_signup: boolean;
  agent_configured: boolean;
  agent_active: boolean;
  hours_saved: boolean;
  uses_agenda: boolean;
  /** Server-read temporary-password flag (app_metadata first). */
  must_change_password?: boolean;
  restaurant: boolean;
  events: boolean;
}

type StepId = "password" | "business" | "whatsapp" | "agent" | "hours" | "team" | "done";

const STEP_ICON: Record<StepId, typeof Check> = {
  password: KeyRound,
  business: Building2,
  whatsapp: MessageCircle,
  agent: Bot,
  hours: CalendarClock,
  team: UsersRound,
  done: PartyPopper,
};

export default function OnboardingPage() {
  const t = useTranslations("Onboarding");
  const router = useRouter();
  const { user, account, accountId, canManageMembers, profileLoading, refreshProfile } = useAuth();
  const [status, setStatus] = useState<Status | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const moduleOn = isModuleEnabled(account?.enabled_modules, "onboarding");

  // app_metadata (server-set) first, then the old user_metadata flag.
  const mustChangePassword =
    passwordChangeFlag(user).required || status?.must_change_password === true;
  const [passwordDone, setPasswordDone] = useState(false);

  const steps = useMemo<StepId[]>(() => {
    const list: StepId[] = [];
    if (mustChangePassword || passwordDone) list.push("password");
    list.push("business", "whatsapp", "agent", "hours", "team", "done");
    return list;
  }, [mustChangePassword, passwordDone]);
  const step = steps[Math.min(index, steps.length - 1)];

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/onboarding", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setStatus((await res.json()) as Status);
    } catch {
      toast.error(t("loadFailed"));
    }
  }, [t]);

  useEffect(() => {
    if (profileLoading) return;
    if (!canManageMembers || !moduleOn) {
      router.replace("/dashboard");
      return;
    }
    void load();
  }, [profileLoading, canManageMembers, moduleOn, router, load]);

  const post = async (body: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) {
        toast.error(
          data.code === "business_name_required"
            ? t("errBusinessName")
            : data.code === "description_required"
              ? t("errDescription")
              : data.code === "migration_pending"
                ? t("errMigration")
                : t("saveFailed"),
        );
        return false;
      }
      return true;
    } catch {
      toast.error(t("saveFailed"));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const next = () => setIndex((i) => Math.min(i + 1, steps.length - 1));
  const back = () => setIndex((i) => Math.max(i - 1, 0));

  const finish = async () => {
    if (await post({ step: "complete" })) {
      try {
        if (accountId) sessionStorage.setItem("onboarding-done", accountId);
      } catch {
        /* storage blocked */
      }
      window.location.href = "/dashboard";
    }
  };

  if (!status) {
    return (
      <div className="flex items-center justify-center py-20 text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" /> {t("loading")}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-foreground">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
        </div>
        {step !== "done" && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void finish()}>
            {t("skip")}
          </Button>
        )}
      </div>

      <ol className="flex flex-wrap gap-2">
        {steps.map((id, i) => {
          const Icon = STEP_ICON[id];
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => setIndex(i)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs",
                  i === index
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border text-muted-foreground hover:bg-muted",
                )}
              >
                <Icon className="size-3.5" />
                {t(`steps.${id}`)}
              </button>
            </li>
          );
        })}
      </ol>

      <Card className="p-5 sm:p-6">
        {step === "password" && (
          <PasswordStep
            done={passwordDone}
            onDone={() => {
              setPasswordDone(true);
              next();
            }}
          />
        )}
        {step === "business" && (
          <BusinessStep
            status={status}
            busy={busy}
            onSave={async (name, type) => {
              if (await post({ step: "business", business_name: name, business_type: type })) {
                await Promise.all([load(), refreshProfile()]);
                next();
              }
            }}
          />
        )}
        {step === "whatsapp" && <WhatsAppStep status={status} onRefresh={load} />}
        {step === "agent" && (
          <AgentStep
            status={status}
            busy={busy}
            onSave={async (answers) => {
              if (await post({ step: "agent", ...answers })) {
                toast.success(t("agent.saved"));
                await load();
                next();
              }
            }}
          />
        )}
        {step === "hours" && <HoursStep status={status} onRefresh={load} />}
        {step === "team" && <TeamStep />}
        {step === "done" && <DoneStep status={status} busy={busy} onFinish={() => void finish()} />}

        {step !== "done" && step !== "business" && step !== "agent" && step !== "password" && (
          <div className="mt-6 flex justify-between gap-2">
            <Button variant="outline" onClick={back} disabled={index === 0}>
              <ArrowLeft className="size-4" /> {t("back")}
            </Button>
            <Button onClick={next}>
              {t("next")} <ArrowRight className="size-4" />
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function StepHead({ title, body }: { title: string; body: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-lg font-semibold text-foreground">{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{body}</p>
    </div>
  );
}

function DoneChip({ label }: { label: string }) {
  return (
    <p className="mb-4 flex items-center gap-2 rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground">
      <Check className="size-4 text-primary" /> {label}
    </p>
  );
}

function PasswordStep({ done, onDone }: { done: boolean; onDone: () => void }) {
  const t = useTranslations("Onboarding.password");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (password.length < 8) return toast.error(t("tooShort"));
    if (password !== confirm) return toast.error(t("mismatch"));
    setSaving(true);
    // The server changes it and clears both flags (/api/onboarding/password).
    let ok = false;
    let code = "";
    try {
      const res = await fetch("/api/onboarding/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      ok = res.ok;
      if (!ok) code = ((await res.json().catch(() => ({}))) as { code?: string }).code ?? "";
    } catch {
      ok = false;
    }
    setSaving(false);
    if (!ok) {
      toast.error(
        code === "same_password"
          ? t("samePassword")
          : code === "weak_password"
            ? t("weak")
            : code === "password_too_short"
              ? t("tooShort")
              : t("failed"),
      );
      return;
    }
    // Pick up the cleared app_metadata in this tab's session.
    void createClient().auth.refreshSession().catch(() => {});
    toast.success(t("saved"));
    onDone();
  };

  return (
    <div>
      <StepHead title={t("title")} body={t("body")} />
      {done ? (
        <>
          <DoneChip label={t("done")} />
          <Button onClick={onDone}>{t("continue")}</Button>
        </>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ob-pass">{t("new")}</Label>
            <Input id="ob-pass" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ob-pass2">{t("confirm")}</Label>
            <Input id="ob-pass2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <Button disabled={saving} onClick={() => void save()}>
              {saving && <Loader2 className="size-4 animate-spin" />} {t("save")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function BusinessStep({
  status,
  busy,
  onSave,
}: {
  status: Status;
  busy: boolean;
  onSave: (name: string, type: BusinessType) => Promise<void>;
}) {
  const t = useTranslations("Onboarding.business");
  const tType = useTranslations("BusinessTypes");
  const [name, setName] = useState(status.business_name);
  const [type, setType] = useState<BusinessType>(status.business_type ?? "general");

  return (
    <div>
      <StepHead title={t("title")} body={t("body")} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="ob-name">{t("name")}</Label>
          <Input id="ob-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label>{t("type")}</Label>
          <Select value={type} onValueChange={(v) => setType(v as BusinessType)}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BUSINESS_TYPES.map((bt) => (
                <SelectItem key={bt} value={bt}>
                  {tType(bt)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t(`typeHint.${type}`)}</p>
      <div className="mt-6 flex justify-end">
        <Button disabled={busy || !name.trim()} onClick={() => void onSave(name.trim(), type)}>
          {busy && <Loader2 className="size-4 animate-spin" />} {t("save")} <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function WhatsAppStep({ status, onRefresh }: { status: Status; onRefresh: () => Promise<void> }) {
  const t = useTranslations("Onboarding.whatsapp");
  return (
    <div>
      <StepHead title={t("title")} body={t("body")} />
      {status.whatsapp_connected ? (
        <DoneChip label={t("connected")} />
      ) : status.embedded_signup ? (
        <div className="space-y-3">
          <WhatsAppEmbeddedSignup />
          <Button variant="outline" size="sm" onClick={() => void onRefresh()}>
            {t("refresh")}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{t("manual")}</p>
          <Link href="/channels?tab=whatsapp" className={buttonVariants({ variant: "outline" })}>
            {t("open")}
          </Link>
        </div>
      )}
      <p className="mt-4 text-xs text-muted-foreground">{t("later")}</p>
    </div>
  );
}

function AgentStep({
  status,
  busy,
  onSave,
}: {
  status: Status;
  busy: boolean;
  onSave: (answers: Record<string, unknown>) => Promise<void>;
}) {
  const t = useTranslations("Onboarding.agent");
  const [description, setDescription] = useState("");
  const [offerings, setOfferings] = useState("");
  const [location, setLocation] = useState("");
  const [tone, setTone] = useState<OnboardingTone>("friendly");
  const [extra, setExtra] = useState("");
  const [autoReply, setAutoReply] = useState(true);

  return (
    <div>
      <StepHead title={t("title")} body={t("body")} />
      {status.agent_configured && <DoneChip label={t("already")} />}
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="ob-desc">{t("description")}</Label>
          <Textarea id="ob-desc" rows={3} maxLength={1500} placeholder={t("descriptionPh")} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ob-offer">{t("offerings")}</Label>
          <Textarea id="ob-offer" rows={4} maxLength={3000} placeholder={t("offeringsPh")} value={offerings} onChange={(e) => setOfferings(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ob-loc">{t("location")}</Label>
            <Input id="ob-loc" maxLength={300} placeholder={t("locationPh")} value={location} onChange={(e) => setLocation(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>{t("tone")}</Label>
            <Select value={tone} onValueChange={(v) => setTone(v as OnboardingTone)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ONBOARDING_TONES.map((tn) => (
                  <SelectItem key={tn} value={tn}>
                    {t(`tones.${tn}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ob-extra">{t("extra")}</Label>
          <Textarea id="ob-extra" rows={2} maxLength={1500} placeholder={t("extraPh")} value={extra} onChange={(e) => setExtra(e.target.value)} />
        </div>
        <label className="flex items-start gap-2 text-sm text-muted-foreground">
          <input type="checkbox" checked={autoReply} onChange={(e) => setAutoReply(e.target.checked)} className="mt-0.5 size-4 accent-[var(--primary)]" />
          <span>{t("autoReply")}</span>
        </label>
        <p className="text-xs text-muted-foreground">{t("editLater")}</p>
      </div>
      <div className="mt-6 flex justify-end">
        <Button
          disabled={busy || !description.trim()}
          onClick={() => void onSave({ description, offerings, location, tone, extra, auto_reply: autoReply })}
        >
          {busy && <Loader2 className="size-4 animate-spin" />} {t("save")} <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function HoursStep({ status, onRefresh }: { status: Status; onRefresh: () => Promise<void> }) {
  const t = useTranslations("Onboarding.hours");
  const [open, setOpen] = useState(false);

  if (status.uses_agenda) {
    return (
      <div>
        <StepHead title={t("title")} body={t("bodyAgenda")} />
        {status.hours_saved && <DoneChip label={t("saved")} />}
        <Button variant="outline" onClick={() => setOpen(true)}>
          <CalendarClock className="size-4" /> {status.hours_saved ? t("edit") : t("set")}
        </Button>
        <BusinessHoursSettings
          open={open}
          onOpenChange={setOpen}
          onSaved={() => {
            void onRefresh();
          }}
        />
      </div>
    );
  }
  // Option a (migration 090): the business type no longer switches its
  // sector module on by itself; on a plan without one it is an add-on.
  const missingSector =
    (status.business_type === "restaurant" && !status.restaurant) ||
    (status.business_type === "events" && !status.events);
  if (missingSector) {
    return (
      <div>
        <StepHead title={t("title")} body={t("bodySectorAddon")} />
        <Link href="/settings?tab=plan" className={buttonVariants({ variant: "outline" })}>
          {t("seeAddons")}
        </Link>
      </div>
    );
  }
  const link = status.restaurant ? "/restaurant" : status.events ? "/events" : null;
  return (
    <div>
      <StepHead
        title={t("title")}
        body={status.restaurant ? t("bodyRestaurant") : status.events ? t("bodyEvents") : t("bodyNone")}
      />
      {link && (
        <Link href={link} className={buttonVariants({ variant: "outline" })}>
          {t("openModule")}
        </Link>
      )}
    </div>
  );
}

function TeamStep() {
  const t = useTranslations("Onboarding.team");
  return (
    <div>
      <StepHead title={t("title")} body={t("body")} />
      <div className="flex flex-wrap gap-2">
        <Link href="/settings?tab=members" className={buttonVariants({ variant: "outline" })}>
          <UsersRound className="size-4" /> {t("invite")}
        </Link>
        <Link href="/catalog" className={buttonVariants({ variant: "outline" })}>
          {t("catalog")}
        </Link>
        <Link href="/settings?tab=ai-agent" className={buttonVariants({ variant: "outline" })}>
          {t("knowledge")}
        </Link>
      </div>
    </div>
  );
}

function DoneStep({ status, busy, onFinish }: { status: Status; busy: boolean; onFinish: () => void }) {
  const t = useTranslations("Onboarding.done");
  const items: { label: string; ok: boolean }[] = [
    { label: t("itemWhatsapp"), ok: status.whatsapp_connected },
    { label: t("itemAgent"), ok: status.agent_configured && status.agent_active },
    ...(status.uses_agenda ? [{ label: t("itemHours"), ok: status.hours_saved }] : []),
  ];
  return (
    <div>
      <StepHead title={t("title")} body={t("body")} />
      <ul className="mb-6 space-y-2">
        {items.map((item) => (
          <li key={item.label} className="flex items-center gap-2 text-sm">
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-full",
                item.ok ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
              )}
            >
              {item.ok ? <Check className="size-3.5" /> : "·"}
            </span>
            <span className={item.ok ? "text-foreground" : "text-muted-foreground"}>
              {item.label} {!item.ok && `(${t("pending")})`}
            </span>
          </li>
        ))}
      </ul>
      <Button disabled={busy} onClick={onFinish}>
        {busy && <Loader2 className="size-4 animate-spin" />} {t("finish")}
      </Button>
    </div>
  );
}
