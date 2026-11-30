"use client";

import { useLocale, useTranslations } from "next-intl";
import { Loader2, MessageCircle, PackagePlus, Sparkles } from "lucide-react";

import { Card } from "@/components/ui/card";
import { SettingsPanelHead } from "@/components/settings/settings-panel-head";
import { SettingsChip, type ChipVariant } from "@/components/settings/settings-chip";
import { UsageBar } from "@/components/plans/usage-bar";
import { MODULE_META } from "@/components/super-admin/modules-panel";
import { useAccountPlan } from "@/hooks/use-account-plan";
import { BUSINESS_TIME_ZONE } from "@/lib/business-timezone";
import { isModuleKey } from "@/lib/modules";
import { MONTHLY_RESOURCES, PLAN_RESOURCES, type PlanState } from "@/lib/plans/types";

const STATE_VARIANT: Record<PlanState, ChipVariant> = {
  none: "muted",
  trial: "warn",
  active: "ok",
  expiring: "warn",
  past_due: "danger",
  suspended: "danger",
};

/**
 * Configuración → Mi plan: the plan, its state, what the account pays each
 * month (plan + add-ons, migration 090), usage, extras and the add-ons it
 * can still ask for.
 */
export function PlanPanel() {
  const t = useTranslations("Plan");
  const tSettings = useTranslations("Settings");
  const tSidebar = useTranslations("Sidebar");
  const locale = useLocale();
  const { info, loading } = useAccountPlan();

  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: BUSINESS_TIME_ZONE,
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(iso));
  const money = (price: number, currency: string) => {
    try {
      return new Intl.NumberFormat(locale, { style: "currency", currency }).format(price);
    } catch {
      return `${price} ${currency}`;
    }
  };

  const upgrade = info ? (
    <a
      href={info.upgrade_url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
    >
      <MessageCircle className="size-4" />
      {info.plan ? t("upgrade") : t("getPlan")}
    </a>
  ) : null;

  return (
    <section>
      <SettingsPanelHead
        title={tSettings("sections.plan")}
        description={t("panelDesc")}
        action={upgrade}
      />

      {loading || !info ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> {t("loading")}
        </div>
      ) : !info.plan ? (
        <Card className="p-5">
          <p className="text-sm text-muted-foreground">{t("noPlan")}</p>
        </Card>
      ) : (
        <div className="space-y-4">
          <Card className="gap-3 p-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Sparkles className="size-5 text-primary" />
              <h3 className="text-lg font-semibold text-foreground">{info.plan.name}</h3>
              <SettingsChip variant={STATE_VARIANT[info.state]}>
                {t(`states.${info.state}`)}
              </SettingsChip>
            </div>
            {info.plan.description ? (
              <p className="text-sm text-muted-foreground">{info.plan.description}</p>
            ) : null}
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              {typeof info.plan.price === "number" ? (
                <span className="text-foreground">
                  {t("pricePer", {
                    price: money(info.plan.price, info.plan.currency ?? "USD"),
                    interval: t(`interval.${info.plan.billing_interval}`),
                  })}
                </span>
              ) : null}
              {info.expires_at ? (
                <span className="text-muted-foreground">
                  {info.state === "trial"
                    ? t("trialUntil", { date: day(info.expires_at) })
                    : t("paidUntil", { date: day(info.expires_at) })}
                </span>
              ) : null}
            </div>
          </Card>

          {info.billing && info.billing.lines.length > 1 ? (
            <Card className="gap-3 p-5">
              <h3 className="text-sm font-semibold text-foreground">{t("billingTitle")}</h3>
              <ul className="space-y-1.5 text-sm">
                {info.billing.lines.map((line, i) => (
                  <li key={line.extra_id ?? `plan-${i}`} className="flex flex-wrap justify-between gap-x-3">
                    <span className="min-w-0 text-foreground">
                      {line.kind === "plan"
                        ? t("billingPlan", { name: line.name ?? "" })
                        : line.name
                          ? t("billingAddon", { name: line.name })
                          : t("billingExtra")}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {t("pricePer", {
                        price: money(line.amount, line.currency),
                        interval: t(`interval.${line.interval}`),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap justify-between gap-x-3 border-t border-border pt-2 text-sm font-semibold text-foreground">
                <span>{t("billingTotal")}</span>
                <span className="tabular-nums">
                  {info.billing.totals
                    .map((total) =>
                      t("pricePer", {
                        price: money(total.amount, total.currency),
                        interval: t(`interval.${total.interval}`),
                      }),
                    )
                    .join(" + ")}
                </span>
              </div>
            </Card>
          ) : null}

          {info.usage ? (
            <Card className="gap-4 p-5">
              <h3 className="text-sm font-semibold text-foreground">{t("usageTitle")}</h3>
              {PLAN_RESOURCES.map((r) => (
                <UsageBar
                  key={r}
                  label={t(`resources.${r}`)}
                  used={info.usage![r]}
                  limit={info.limits[r]}
                  monthly={MONTHLY_RESOURCES.has(r)}
                />
              ))}
              <p className="text-xs text-muted-foreground">{t("usageNote")}</p>
            </Card>
          ) : null}

          {info.extras.length > 0 ? (
            <Card className="gap-3 p-5">
              <h3 className="text-sm font-semibold text-foreground">{t("extrasTitle")}</h3>
              <ul className="space-y-1.5 text-sm">
                {info.extras.map((e) => (
                  <li key={e.id} className="flex flex-wrap justify-between gap-x-3 text-foreground">
                    <span>
                      {e.addon_name
                        ? t("billingAddon", { name: e.addon_name })
                        : e.resource === "module"
                        ? t("extraModule", {
                            name:
                              e.module_key && isModuleKey(e.module_key)
                                ? tSidebar(MODULE_META[e.module_key].labelKey)
                                : (e.module_key ?? ""),
                          })
                        : t("extraResource", {
                            quantity: new Intl.NumberFormat(locale).format(e.quantity),
                            resource: t(`resourceShort.${e.resource}`),
                          })}
                    </span>
                    <span className="text-muted-foreground">
                      {e.expires_at ? t("extraUntil", { date: day(e.expires_at) }) : t("extraPermanent")}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          {info.available_addons && info.available_addons.length > 0 ? (
            <Card className="gap-3 p-5">
              <div>
                <h3 className="text-sm font-semibold text-foreground">{t("addonsTitle")}</h3>
                <p className="text-xs text-muted-foreground">{t("addonsHint")}</p>
              </div>
              <ul className="grid gap-3 sm:grid-cols-2">
                {info.available_addons.map((a) => (
                  <li key={a.id} className="flex flex-col gap-2 rounded-md border border-border p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                        <PackagePlus className="size-4 text-primary" />
                        {a.name}
                      </span>
                      {typeof a.price === "number" ? (
                        <span className="text-sm tabular-nums text-foreground">
                          {t("pricePer", { price: money(a.price, a.currency ?? "USD"), interval: t("interval.month") })}
                        </span>
                      ) : null}
                    </div>
                    {a.description ? (
                      <p className="text-xs text-muted-foreground">{a.description}</p>
                    ) : null}
                    <a
                      href={a.request_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-auto inline-flex w-fit items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                    >
                      <MessageCircle className="size-3.5" />
                      {t("addonRequest")}
                    </a>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      )}
    </section>
  );
}
