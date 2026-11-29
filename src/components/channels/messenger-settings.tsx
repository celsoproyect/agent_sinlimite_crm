'use client';

// ============================================================
// MessengerSettings — Canales → Facebook Messenger (module `messenger`).
//
// Connects one Facebook Page through Facebook Login for Business
// (/api/integrations/messenger/connect). With several Pages the callback
// comes back with ?messenger=choose and the person picks one here. Once
// connected, the Page's Messenger chats land in the inbox and the AI
// agent answers them (the switch below). Tokens stay on the server.
// ============================================================

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bot, Copy, Loader2, MessageCircle, Unplug } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { PermissionsExplainer } from './permissions-explainer';

interface MessengerStatus {
  configured: boolean;
  migrationPending: boolean;
  connected: boolean;
  pageId: string | null;
  pageName: string | null;
  pagePictureUrl: string | null;
  aiEnabled: boolean;
  permissions: string[];
  redirectUri: string;
  webhookUrl: string;
}

interface PageOption {
  id: string;
  name: string;
  pictureUrl: string | null;
  canMessage: boolean;
}

const RESULT_KEYS = [
  'connected',
  'denied',
  'error',
  'forbidden',
  'not_configured',
  'migration',
  'in_use',
  'no_pages',
  'no_messaging',
] as const;
type ResultKey = (typeof RESULT_KEYS)[number];

function PageAvatar({ url }: { url: string | null }) {
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" className="size-10 shrink-0 rounded-full object-cover" />
  ) : (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted">
      <MessageCircle className="size-4 text-muted-foreground" />
    </div>
  );
}

export function MessengerSettings() {
  const t = useTranslations('Channels.messenger');
  const [status, setStatus] = useState<MessengerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [pages, setPages] = useState<PageOption[] | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/integrations/messenger/status', { cache: 'no-store' });
      if (res.ok) {
        setStatus((await res.json()) as MessengerStatus);
        setLoadError(null);
      } else {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setLoadError(`${res.status}${body?.error ? ` · ${body.error}` : ''}`);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadPages = useCallback(async () => {
    const res = await fetch('/api/integrations/messenger/pages', { cache: 'no-store' });
    if (!res.ok) {
      setChoosing(false);
      toast.error(res.status === 410 ? t('chooseExpired') : t('result.error'));
      return;
    }
    setPages(((await res.json()) as { pages: PageOption[] }).pages);
  }, [t]);

  // The OAuth callback comes back with ?messenger=<result>.
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('messenger');
    if (!result) return;
    url.searchParams.delete('messenger');
    window.history.replaceState(null, '', url.toString());
    if (result === 'choose') {
      setChoosing(true);
      void loadPages();
      return;
    }
    if (!RESULT_KEYS.includes(result as ResultKey)) return;
    if (result === 'connected') toast.success(t('result.connected'));
    else toast.error(t(`result.${result as ResultKey}`));
  }, [t, loadPages]);

  async function handleChoose(pageId: string) {
    setBusy(true);
    const res = await fetch('/api/integrations/messenger/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_id: pageId }),
    });
    setBusy(false);
    const body = (await res.json().catch(() => null)) as { result?: string; error?: string } | null;
    if (res.ok) {
      toast.success(t('result.connected'));
      setChoosing(false);
      setPages(null);
      void load();
      return;
    }
    if (res.status === 410) {
      toast.error(t('chooseExpired'));
      setChoosing(false);
      return;
    }
    const key = (body?.result ?? 'error') as ResultKey;
    toast.error(t(`result.${RESULT_KEYS.includes(key) ? key : 'error'}`));
  }

  async function handleDisconnect() {
    if (!window.confirm(t('disconnectConfirm'))) return;
    setBusy(true);
    const res = await fetch('/api/integrations/messenger/disconnect', { method: 'DELETE' });
    setBusy(false);
    if (!res.ok) {
      toast.error(t('saveFailed'));
      return;
    }
    toast.success(t('disconnected'));
    void load();
  }

  async function handleToggleAi(next: boolean) {
    setBusy(true);
    const res = await fetch('/api/integrations/messenger/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ai_enabled: next }),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(t('saveFailed'));
      return;
    }
    setStatus((s) => (s ? { ...s, aiEnabled: next } : s));
  }

  function copy(text: string) {
    void navigator.clipboard?.writeText(text).then(() => toast.success(t('copied')));
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="text-primary size-6 animate-spin" />
      </div>
    );
  }
  if (!status) {
    return (
      <section className="max-w-2xl space-y-4">
        <SettingsPanelHead title={t('title')} description={t('description')} />
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
            <p className="text-sm text-amber-600">
              {t('loadFailed')} {loadError && <span className="text-muted-foreground">({loadError})</span>}
            </p>
            <Button type="button" variant="outline" onClick={() => void load()}>
              {t('retry')}
            </Button>
          </CardContent>
        </Card>
      </section>
    );
  }

  return (
    <section className="max-w-2xl animate-in fade-in-50 space-y-6 duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <MessageCircle className="size-4 text-primary" />
            {t('pageTitle')}
          </CardTitle>
          <CardDescription className="text-muted-foreground">{t('pageDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {status.migrationPending && <p className="text-sm text-amber-600">{t('migrationPending')}</p>}
          {!status.configured && <p className="text-sm text-amber-600">{t('notConfigured')}</p>}

          {choosing ? (
            <div className="space-y-2">
              <p className="text-sm text-foreground">{t('chooseTitle')}</p>
              {!pages ? (
                <Loader2 className="text-primary size-5 animate-spin" />
              ) : (
                <ul className="space-y-2">
                  {pages.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-2">
                      <PageAvatar url={p.pictureUrl} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                        {!p.canMessage && <p className="text-xs text-amber-600">{t('noMessagingRole')}</p>}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy || !p.canMessage}
                        onClick={() => void handleChoose(p.id)}
                      >
                        {t('choose')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={() => setChoosing(false)} disabled={busy}>
                {t('cancel')}
              </Button>
            </div>
          ) : status.connected ? (
            <div className="flex flex-wrap items-center gap-3">
              <PageAvatar url={status.pagePictureUrl} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{status.pageName ?? status.pageId}</p>
                <p className="text-xs text-muted-foreground">{t('connectedHint')}</p>
              </div>
              <Button type="button" variant="outline" onClick={handleDisconnect} disabled={busy}>
                <Unplug className="size-4" />
                {t('disconnect')}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{t('notConnected')}</p>
              <Button
                type="button"
                disabled={!status.configured || status.migrationPending}
                onClick={() => {
                  window.location.href = '/api/integrations/messenger/connect';
                }}
              >
                <MessageCircle className="size-4" />
                {t('connect')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {status.connected && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-foreground">
              <Bot className="size-4 text-primary" />
              {t('aiTitle')}
            </CardTitle>
            <CardDescription className="text-muted-foreground">{t('aiDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm text-foreground">{t('aiSwitch')}</span>
              <Switch checked={status.aiEnabled} onCheckedChange={handleToggleAi} disabled={busy} />
            </div>
          </CardContent>
        </Card>
      )}

      <PermissionsExplainer permissions={status.permissions} />

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">{t('setupTitle')}</CardTitle>
          <CardDescription className="text-muted-foreground">{t('setupDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {[
            { label: t('webhookUrl'), value: status.webhookUrl },
            { label: t('redirectUri'), value: status.redirectUri },
          ].map((row) => (
            <div key={row.label} className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">{row.label}</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs text-foreground">
                  {row.value}
                </code>
                <Button type="button" variant="ghost" size="icon" onClick={() => copy(row.value)} aria-label={t('copy')}>
                  <Copy className="size-4" />
                </Button>
              </div>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{t('windowNote')}</p>
        </CardContent>
      </Card>
    </section>
  );
}
