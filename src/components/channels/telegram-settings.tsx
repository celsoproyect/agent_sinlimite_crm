'use client';

// ============================================================
// TelegramSettings — Channels → Notificaciones por Telegram
//
// Lets an account admin wire up a Telegram bot to receive a message
// every time the lead-form connector (see LeadFormSettings) captures
// a new lead. Telegram was chosen over WhatsApp for this notification
// specifically because it has no 24-hour re-engagement window — once
// the owner's chat has messaged the bot once, the bot can message it
// at any time (see src/lib/telegram/send.ts).
//
// The bot token never comes to the browser: /api/telegram/settings
// stores it encrypted and only answers whether one is saved and its last
// 4 characters, so the card shows a masked "saved" state with a field to
// replace it. The notification switch, the detected chat id and the
// weekly summary switch stay direct RLS column writes. "Detectar chat" /
// "Enviar prueba" go through authenticated API routes, because
// Telegram's API doesn't send permissive CORS headers.
// ============================================================

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Send, Sparkles, MessageCircle, BarChart3, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { isModuleEnabled } from '@/lib/modules';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';

interface TelegramRow {
  telegram_notify_enabled: boolean;
  /** A bot token is saved (it is never sent to the browser). */
  configured: boolean;
  /** Its last 4 characters, for the masked field. */
  hint: string | null;
  telegram_chat_id: string | null;
  telegram_admin_chat_enabled: boolean;
}

/** Spanish fallbacks until these keys are added to messages/*.json. */
const FALLBACK: Record<string, string> = {
  tokenConfigured: 'Token guardado (termina en {hint}). Pega uno nuevo para reemplazarlo.',
  tokenReplacePlaceholder: 'Pega un token nuevo para reemplazarlo',
  removeToken: 'Quitar token',
  tokenRemoved: 'Token del bot eliminado',
  tokenInvalid: 'Ese token no parece válido. Cópialo completo desde @BotFather.',
};

export function TelegramSettings() {
  const supabase = createClient();
  const { accountId, account, canEditSettings, profileLoading } = useAuth();
  const t = useTranslations('Channels.telegram');
  const tx = (key: string, values?: Record<string, string>) =>
    t.has(key)
      ? t(key, values)
      : Object.entries(values ?? {}).reduce((text, [k, v]) => text.replace(`{${k}}`, v), FALLBACK[key] ?? key);

  const [row, setRow] = useState<TelegramRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [tokenInput, setTokenInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [chatName, setChatName] = useState<string | null>(null);
  const [togglingAssistant, setTogglingAssistant] = useState(false);
  // null = migration 065 not run yet (no weekly_report_enabled column).
  const [weeklyEnabled, setWeeklyEnabled] = useState<boolean | null>(null);
  const [savingWeekly, setSavingWeekly] = useState(false);
  const [sendingWeekly, setSendingWeekly] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      let loaded: TelegramRow | null = null;
      try {
        const res = await fetch('/api/telegram/settings', { cache: 'no-store' });
        if (res.ok) loaded = (await res.json()) as TelegramRow;
        else console.error('[TelegramSettings] load error:', res.status);
      } catch (err) {
        console.error('[TelegramSettings] load error:', err);
      }
      if (cancelled) return;
      if (!loaded) {
        toast.error(t('loadFailed'));
        setLoading(false);
        return;
      }
      setRow(loaded);
      setTokenInput('');
      setLoading(false);

      const { data: weekly, error: weeklyErr } = await supabase
        .from('accounts')
        .select('weekly_report_enabled')
        .eq('id', accountId)
        .single();
      if (cancelled) return;
      if (weeklyErr && weeklyErr.code !== '42703') {
        console.error('[TelegramSettings] weekly report load error:', weeklyErr);
      }
      setWeeklyEnabled(weeklyErr ? null : (weekly as { weekly_report_enabled: boolean }).weekly_report_enabled);
    })();
    return () => {
      cancelled = true;
    };
  }, [accountId, supabase, t]);

  async function handleSaveToken() {
    if (!accountId || !row) return;
    const nextToken = tokenInput.trim();
    if (!nextToken) return;
    setSaving(true);
    try {
      // A new bot can't message the old chat until it is detected again,
      // so the server resets the chat for a different token; re-saving
      // the same token keeps it.
      const res = await fetch('/api/telegram/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bot_token: nextToken }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error === 'invalid_token' ? tx('tokenInvalid') : t('saveFailed'));
        return;
      }
      setRow(json as TelegramRow);
      setTokenInput('');
      if (!json.unchanged) setChatName(null);
      toast.success(t('tokenSaved'));
    } catch (err) {
      console.error('[TelegramSettings] save token error:', err);
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleRemoveToken() {
    if (!row) return;
    setRemoving(true);
    try {
      const res = await fetch('/api/telegram/settings', { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(t('saveFailed'));
        return;
      }
      setRow(json as TelegramRow);
      setTokenInput('');
      setChatName(null);
      toast.success(tx('tokenRemoved'));
    } catch (err) {
      console.error('[TelegramSettings] remove token error:', err);
      toast.error(t('saveFailed'));
    } finally {
      setRemoving(false);
    }
  }

  async function handleToggle(next: boolean) {
    if (!accountId || !row) return;
    setSaving(true);
    const { data, error } = await supabase
      .from('accounts')
      .update({ telegram_notify_enabled: next })
      .eq('id', accountId)
      .select('id');
    setSaving(false);
    if (error || !data?.length) {
      console.error('[TelegramSettings] toggle error:', error);
      toast.error(t('saveFailed'));
      return;
    }
    setRow({ ...row, telegram_notify_enabled: next });
    toast.success(next ? t('enabled') : t('disabled'));
  }

  async function handleDetectChat() {
    if (!accountId) return;
    setDetecting(true);
    try {
      const res = await fetch('/api/telegram/detect-chat', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || t('detectFailed'));
        return;
      }
      // Detecting a chat is the last setup step, so notifications turn on
      // with it; the switch below can still turn them off.
      const { data, error } = await supabase
        .from('accounts')
        .update({ telegram_chat_id: json.chat_id, telegram_notify_enabled: true })
        .eq('id', accountId)
        .select('id');
      if (error || !data?.length) {
        console.error('[TelegramSettings] persist chat id error:', error);
        toast.error(t('saveFailed'));
        return;
      }
      setRow((prev) =>
        prev ? { ...prev, telegram_chat_id: json.chat_id, telegram_notify_enabled: true } : prev,
      );
      setChatName(json.name);
      toast.success(t('detectSuccess', { name: json.name }));
    } catch (err) {
      console.error('[TelegramSettings] detect chat error:', err);
      toast.error(t('detectFailed'));
    } finally {
      setDetecting(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    try {
      const res = await fetch('/api/telegram/test', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || t('testFailed'));
        return;
      }
      toast.success(t('testSuccess'));
    } catch (err) {
      console.error('[TelegramSettings] test error:', err);
      toast.error(t('testFailed'));
    } finally {
      setTesting(false);
    }
  }

  async function handleToggleAssistant(next: boolean) {
    if (!row) return;
    setTogglingAssistant(true);
    try {
      const res = await fetch('/api/telegram/admin-chat', { method: next ? 'POST' : 'DELETE' });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || (next ? t('assistantEnableFailed') : t('assistantDisableFailed')));
        return;
      }
      setRow((prev) => (prev ? { ...prev, telegram_admin_chat_enabled: next } : prev));
      toast.success(next ? t('assistantEnabled') : t('assistantDisabled'));
    } catch (err) {
      console.error('[TelegramSettings] toggle assistant error:', err);
      toast.error(next ? t('assistantEnableFailed') : t('assistantDisableFailed'));
    } finally {
      setTogglingAssistant(false);
    }
  }

  async function handleToggleWeekly(next: boolean) {
    if (!accountId) return;
    setSavingWeekly(true);
    const { data, error } = await supabase
      .from('accounts')
      .update({ weekly_report_enabled: next })
      .eq('id', accountId)
      .select('id');
    setSavingWeekly(false);
    if (error || !data?.length) {
      console.error('[TelegramSettings] weekly toggle error:', error);
      toast.error(t('saveFailed'));
      return;
    }
    setWeeklyEnabled(next);
    toast.success(next ? t('weeklyEnabled') : t('weeklyDisabled'));
  }

  async function handleSendWeekly() {
    setSendingWeekly(true);
    try {
      const res = await fetch('/api/reports/weekly-summary', { method: 'POST' });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || t('weeklySendFailed'));
        return;
      }
      toast.success(t('weeklySent'));
    } catch (err) {
      console.error('[TelegramSettings] weekly send error:', err);
      toast.error(t('weeklySendFailed'));
    } finally {
      setSendingWeekly(false);
    }
  }

  if (loading || profileLoading || !row) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="text-primary size-6 animate-spin" />
      </div>
    );
  }

  const hasToken = row.configured;
  const hasChat = !!row.telegram_chat_id;

  return (
    <section className="max-w-2xl animate-in fade-in-50 space-y-6 duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <MessageCircle className="size-4 text-primary" />
            {t('botTitle')}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t('botDesc')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {hasToken && (
            <p className="text-xs text-muted-foreground">
              {tx('tokenConfigured', { hint: row.hint ? `…${row.hint}` : '••••' })}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Input
              type="password"
              autoComplete="off"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder={hasToken ? tx('tokenReplacePlaceholder') : t('tokenPlaceholder')}
              disabled={!canEditSettings}
              className="min-w-0 max-w-sm flex-1"
            />
            {canEditSettings && (
              <Button type="button" variant="outline" onClick={handleSaveToken} disabled={saving || !tokenInput.trim()}>
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                {t('saveToken')}
              </Button>
            )}
            {canEditSettings && hasToken && (
              <Button type="button" variant="ghost" onClick={handleRemoveToken} disabled={removing}>
                {removing ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                {tx('removeToken')}
              </Button>
            )}
          </div>

          {hasToken && canEditSettings && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" variant="outline" onClick={handleDetectChat} disabled={detecting}>
                {detecting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Sparkles className="size-4" />
                )}
                {t('detectChat')}
              </Button>
              {hasChat && (
                <span className="text-xs text-muted-foreground">
                  {chatName ? t('chatDetectedAs', { name: chatName }) : t('chatDetected')}
                </span>
              )}
            </div>
          )}

          {hasChat && canEditSettings && (
            <div className="pt-1">
              <Button type="button" variant="outline" onClick={handleTest} disabled={testing}>
                {testing ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                {t('sendTest')}
              </Button>
            </div>
          )}

          {!canEditSettings && (
            <p className="text-xs text-muted-foreground">{t('adminOnlyHint')}</p>
          )}
        </CardContent>
      </Card>

      {hasToken && hasChat && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('enableTitle')}</CardTitle>
            <CardDescription className="text-muted-foreground">{t('enableDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4">
            <span className="text-sm text-foreground">
              {row.telegram_notify_enabled ? t('statusOn') : t('statusOff')}
            </span>
            <Switch
              checked={row.telegram_notify_enabled}
              disabled={!canEditSettings || saving}
              onCheckedChange={handleToggle}
            />
          </CardContent>
        </Card>
      )}

      {hasToken && hasChat && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('assistantTitle')}</CardTitle>
            <CardDescription className="text-muted-foreground">{t('assistantDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4">
            <span className="text-sm text-foreground">
              {row.telegram_admin_chat_enabled ? t('statusOn') : t('statusOff')}
            </span>
            <Switch
              checked={row.telegram_admin_chat_enabled}
              disabled={!canEditSettings || togglingAssistant}
              onCheckedChange={handleToggleAssistant}
            />
          </CardContent>
        </Card>
      )}

      {hasToken && hasChat && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-foreground">
              <BarChart3 className="size-4 text-primary" />
              {t('weeklyTitle')}
            </CardTitle>
            <CardDescription className="text-muted-foreground">{t('weeklyDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {weeklyEnabled === null ? (
              <p className="text-xs text-muted-foreground">{t('weeklyMigrationPending')}</p>
            ) : (
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-foreground">
                  {weeklyEnabled ? t('statusOn') : t('statusOff')}
                </span>
                <Switch
                  checked={weeklyEnabled}
                  disabled={!canEditSettings || savingWeekly}
                  onCheckedChange={handleToggleWeekly}
                />
              </div>
            )}
            {canEditSettings && (
              <Button type="button" variant="outline" onClick={handleSendWeekly} disabled={sendingWeekly}>
                {sendingWeekly ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                {t('weeklySendNow')}
              </Button>
            )}
          </CardContent>
        </Card>
      )}
    </section>
  );
}
