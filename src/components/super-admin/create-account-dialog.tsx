'use client';

// Super admin → Cuentas y consumo → "Crear cuenta de cliente" (migration
// 088). One form creates the owner's login and the account with its
// business type and plan, then shows the access details to hand over.

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Copy, Loader2, MessageCircle, RefreshCw } from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { BUSINESS_TYPES, type BusinessType } from '@/lib/accounts/business-types';
import { TRIAL_DAYS, type Plan } from '@/lib/plans/types';
import { businessToday } from '@/lib/business-timezone';
import { addDaysISO } from '@/lib/bookings/ranges';
import { formatMoney } from './plans-panel';

function newPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

interface Created {
  email: string;
  password: string;
  login_url: string;
  business_name: string;
}

export function CreateAccountDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const t = useTranslations('SuperAdmin.createAccount');
  const tType = useTranslations('BusinessTypes');
  const locale = useLocale();

  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(newPassword);
  const [planId, setPlanId] = useState('');
  const [businessType, setBusinessType] = useState<BusinessType>('general');
  const [status, setStatus] = useState<'trial' | 'active'>('trial');
  const [trialDays, setTrialDays] = useState(String(TRIAL_DAYS));
  const [paidUntil, setPaidUntil] = useState(() => addDaysISO(businessToday(), 30));
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (!open || plans) return;
    void (async () => {
      try {
        const res = await fetch('/api/super-admin/plans', { cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        const list = ((data.plans ?? []) as Plan[]).filter((p) => p.is_active);
        setPlans(list);
        if (list[0]) setPlanId((cur) => cur || list[0].id);
      } catch {
        setPlans([]);
        toast.error(t('plansFailed'));
      }
    })();
  }, [open, plans, t]);

  const reset = () => {
    setBusinessName('');
    setOwnerName('');
    setEmail('');
    setPassword(newPassword());
    setBusinessType('general');
    setStatus('trial');
    setTrialDays(String(TRIAL_DAYS));
    setCreated(null);
    setCopied(null);
  };

  const close = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const submit = async () => {
    if (!businessName.trim() || !email.trim() || !planId) {
      toast.error(t('missingFields'));
      return;
    }
    if (password.length < 8) {
      toast.error(t('passwordShort'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/super-admin/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          business_name: businessName,
          owner_name: ownerName,
          email,
          password,
          plan_id: planId,
          business_type: businessType,
          status,
          trial_days: status === 'trial' ? Number(trialDays) : undefined,
          expires_on: status === 'active' ? paidUntil || null : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = data.code as string | undefined;
        toast.error(
          code === 'email_exists'
            ? t('emailExists')
            : code === 'invalid_email'
              ? t('invalidEmail')
              : code === 'password_too_short'
                ? t('passwordShort')
                : code === 'business_name_required' || code === 'plan_required'
                  ? t('missingFields')
                  : t('createFailed'),
        );
        return;
      }
      setCreated({
        email: data.email,
        password,
        login_url: data.login_url,
        business_name: businessName.trim(),
      });
      onCreated();
    } catch {
      toast.error(t('createFailed'));
    } finally {
      setSaving(false);
    }
  };

  const message = created
    ? t('shareText', {
        business: created.business_name,
        url: created.login_url,
        email: created.email,
        password: created.password,
      })
    : '';

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
    } catch {
      toast.error(t('copyFailed'));
    }
  };

  const CopyButton = ({ id, text }: { id: string; text: string }) => (
    <Button type="button" variant="outline" size="icon" onClick={() => void copy(id, text)} aria-label={t('copy')}>
      {copied === id ? <Check className="size-4" /> : <Copy className="size-4" />}
    </Button>
  );

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{created ? t('doneTitle') : t('title')}</DialogTitle>
          <DialogDescription>{created ? t('doneDesc') : t('description')}</DialogDescription>
        </DialogHeader>

        {created ? (
          <div className="space-y-3">
            {(
              [
                ['url', t('loginUrl'), created.login_url],
                ['email', t('email'), created.email],
                ['password', t('password'), created.password],
              ] as const
            ).map(([id, label, value]) => (
              <div key={id} className="space-y-1.5">
                <Label>{label}</Label>
                <div className="flex gap-2">
                  <Input readOnly value={value} className="font-mono text-sm" />
                  <CopyButton id={id} text={value} />
                </div>
              </div>
            ))}
            <p className="text-xs text-muted-foreground">{t('passwordNote')}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => void copy('all', message)}>
                {copied === 'all' ? <Check className="size-4" /> : <Copy className="size-4" />}
                {t('copyAll')}
              </Button>
              <a
                href={`https://wa.me/?text=${encodeURIComponent(message)}`}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: 'outline' })}
              >
                <MessageCircle className="size-4" />
                {t('shareWhatsApp')}
              </a>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="ca-business">{t('businessName')}</Label>
              <Input id="ca-business" value={businessName} onChange={(e) => setBusinessName(e.target.value)} maxLength={120} />
            </div>
            <div className="space-y-1.5">
              <Label>{t('businessType')}</Label>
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
              <p className="text-xs text-muted-foreground">{t('businessTypeHint')}</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ca-owner">{t('ownerName')}</Label>
                <Input id="ca-owner" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} maxLength={120} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ca-email">{t('email')}</Label>
                <Input id="ca-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ca-password">{t('password')}</Label>
              <div className="flex gap-2">
                <Input
                  id="ca-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="font-mono"
                  autoComplete="off"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => setPassword(newPassword())}
                  aria-label={t('regenerate')}
                >
                  <RefreshCw className="size-4" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t('passwordHint')}</p>
            </div>
            <div className="space-y-1.5">
              <Label>{t('plan')}</Label>
              {plans === null ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> {t('loadingPlans')}
                </div>
              ) : plans.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('noPlans')}</p>
              ) : (
                <Select value={planId} onValueChange={(v) => setPlanId(v ?? "")}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder={t('pickPlan')} />
                  </SelectTrigger>
                  <SelectContent>
                    {plans.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name} · {formatMoney(p.price, p.currency, locale)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t('status')}</Label>
                <Select value={status} onValueChange={(v) => setStatus(v as 'trial' | 'active')}>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="trial">{t('statusTrial')}</SelectItem>
                    <SelectItem value="active">{t('statusActive')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {status === 'trial' ? (
                <div className="space-y-1.5">
                  <Label htmlFor="ca-days">{t('trialDays')}</Label>
                  <Input
                    id="ca-days"
                    type="number"
                    min={1}
                    max={365}
                    value={trialDays}
                    onChange={(e) => setTrialDays(e.target.value)}
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="ca-paid">{t('paidUntil')}</Label>
                  <Input id="ca-paid" type="date" value={paidUntil} onChange={(e) => setPaidUntil(e.target.value)} />
                </div>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          {created ? (
            <>
              <Button variant="outline" onClick={reset}>
                {t('createAnother')}
              </Button>
              <Button onClick={() => close(false)}>{t('close')}</Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={() => close(false)} disabled={saving}>
                {t('cancel')}
              </Button>
              <Button onClick={() => void submit()} disabled={saving || !plans?.length}>
                {saving && <Loader2 className="size-4 animate-spin" />}
                {t('create')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
