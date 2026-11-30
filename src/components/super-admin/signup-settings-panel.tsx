'use client';

// Super admin → Registro (migration 088): open or close the public
// trial signup, pick the trial plan and its length.

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Copy, Loader2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Card } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { SettingsChip } from '@/components/settings/settings-chip';
import type { Plan } from '@/lib/plans/types';
import { formatMoney } from './plans-panel';

interface SignupData {
  migrated: boolean;
  enabled: boolean;
  plan_id: string | null;
  plan_name: string | null;
  trial_days: number;
  open: boolean;
  captcha_configured: boolean;
  signup_url: string;
  callback_url: string;
  plans: Plan[];
}

const NO_PLAN = '__none__';

export function SignupSettingsPanel() {
  const t = useTranslations('SuperAdmin.signup');
  const locale = useLocale();
  const [data, setData] = useState<SignupData | null>(null);
  const [saving, setSaving] = useState(false);
  const [days, setDays] = useState('14');
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/super-admin/signup', { cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setData(body);
      setDays(String(body.trial_days));
    } catch {
      toast.error(t('loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await fetch('/api/super-admin/signup', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = body.code as string | undefined;
        toast.error(
          code === 'plan_required'
            ? t('planRequired')
            : code === 'captcha_not_configured'
              ? t('captchaRequired')
              : code === 'signup_not_migrated'
                ? t('migrationPending')
                : t('saveFailed'),
        );
        return;
      }
      setData(body);
      setDays(String(body.trial_days));
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    } catch {
      /* clipboard blocked */
    }
  };

  if (!data) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> {t('loading')}
      </div>
    );
  }

  const activePlans = data.plans.filter((p) => p.is_active);

  return (
    <div className="space-y-4">
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          <SettingsChip variant={data.open ? 'ok' : 'muted'}>
            {data.open ? t('stateOpen') : t('stateClosed')}
          </SettingsChip>
        }
      />

      {!data.migrated && (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('migrationPending')}
        </p>
      )}

      <Card className="space-y-5 p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <Label className="text-sm font-medium">{t('enabled')}</Label>
            <p className="mt-1 text-sm text-muted-foreground">{t('enabledHint')}</p>
          </div>
          <Switch
            checked={data.enabled}
            disabled={saving || !data.migrated}
            onCheckedChange={(v) => void save({ enabled: v })}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t('plan')}</Label>
            <Select
              value={data.plan_id ?? NO_PLAN}
              disabled={saving || !data.migrated}
              onValueChange={(v) => void save({ plan_id: v === NO_PLAN ? null : v })}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PLAN}>{t('noPlan')}</SelectItem>
                {activePlans.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name} · {formatMoney(p.price, p.currency, locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t('planHint')}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="signup-days">{t('trialDays')}</Label>
            <div className="flex gap-2">
              <Input
                id="signup-days"
                type="number"
                min={1}
                max={90}
                value={days}
                disabled={saving || !data.migrated}
                onChange={(e) => setDays(e.target.value)}
              />
              <Button
                variant="outline"
                disabled={saving || !data.migrated || days === String(data.trial_days)}
                onClick={() => void save({ trial_days: Number(days) })}
              >
                {t('save')}
              </Button>
            </div>
          </div>
        </div>
      </Card>

      <Card className="space-y-3 p-5">
        <h3 className="text-sm font-semibold">{t('checklistTitle')}</h3>
        <ul className="space-y-2 text-sm">
          <li className="flex gap-2">
            <SettingsChip variant={data.captcha_configured ? 'ok' : 'warn'}>
              {data.captcha_configured ? t('ok') : t('recommended')}
            </SettingsChip>
            <span className="text-muted-foreground">{t('captchaItem')}</span>
          </li>
          <li className="flex gap-2">
            <SettingsChip variant={data.plan_name ? 'ok' : 'warn'}>
              {data.plan_name ? t('ok') : t('missing')}
            </SettingsChip>
            <span className="text-muted-foreground">{t('planItem')}</span>
          </li>
          <li className="flex gap-2">
            <SettingsChip variant="muted">{t('manual')}</SettingsChip>
            <span className="text-muted-foreground">{t('smtpItem')}</span>
          </li>
          <li className="flex gap-2">
            <SettingsChip variant="muted">{t('manual')}</SettingsChip>
            <span className="text-muted-foreground">{t('redirectItem')}</span>
          </li>
        </ul>
        {(
          [
            ['signup', t('signupUrl'), data.signup_url],
            ['callback', t('callbackUrl'), `${data.callback_url}**`],
          ] as const
        ).map(([id, label, value]) => (
          <div key={id} className="space-y-1.5">
            <Label>{label}</Label>
            <div className="flex gap-2">
              <Input readOnly value={value} className="font-mono text-sm" />
              <Button variant="outline" size="icon" onClick={() => void copy(id, value)} aria-label={t('copy')}>
                {copied === id ? <Check className="size-4" /> : <Copy className="size-4" />}
              </Button>
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
