'use client';

// ============================================================
// WhatsAppEmbeddedSignup — Canales → WhatsApp (module
// `whatsapp_embedded_signup`, migration 087).
//
// "Conectar WhatsApp" opens Meta's Embedded Signup v4 with the Facebook
// JS SDK (config_id = META_WA_ES_CONFIG_ID), either for a NEW number
// (asks the 6-digit PIN first, the number gets registered) or for a
// number that stays on the WhatsApp Business app (Coexistence, never
// registered). Meta posts WA_EMBEDDED_SIGNUP events to this window; each
// one is logged through /session, and the code + ids go to /complete,
// which does everything else server side. Tokens never reach the browser.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, CreditCard, ExternalLink, Loader2, MessageCircle, Smartphone, Unplug } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { parseSignupMessage, type SignupEvent } from '@/lib/whatsapp/embedded-signup-events';

interface Connection {
  phoneNumberId: string | null;
  wabaId: string | null;
  status: 'connected' | 'disconnected';
  connectedAt: string | null;
  registrationError: string | null;
  mode: 'manual' | 'embedded' | 'direct';
  coexistence: boolean;
  historySyncStatus: string | null;
  accountEvent: string | null;
}

interface Status {
  configured: boolean;
  appId: string | null;
  configId: string | null;
  graphVersion: string;
  migrationPending: boolean;
  connection: Connection | null;
}

type Flow = 'new' | 'coexistence';

interface FbLoginResponse {
  authResponse?: { code?: string } | null;
  status?: string;
}
interface FbSdk {
  init(opts: Record<string, unknown>): void;
  login(cb: (r: FbLoginResponse) => void, opts: Record<string, unknown>): void;
}
declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_ID = 'facebook-jssdk';
const WA_MANAGER_URL = 'https://business.facebook.com/wa/manage/home/';
const PAYMENT_HELP_URL = 'https://www.facebook.com/business/help/488291839463771';
const OFFBOARD_EVENTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED', 'ACCOUNT_DELETED']);

const ERROR_KEYS = new Set([
  'not_configured',
  'invalid_input',
  'pin_required',
  'exchange_failed',
  'no_phone',
  'choose_phone',
  'phone_taken',
  'other_number_connected',
  'subscribe_failed',
  'register_failed',
  'save_failed',
  'module_disabled',
]);

let sdkPromise: Promise<FbSdk> | null = null;

/** Loads and initialises the Facebook JS SDK once per page. */
function loadFacebookSdk(appId: string, version: string): Promise<FbSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<FbSdk>((resolve, reject) => {
    window.fbAsyncInit = () => {
      if (!window.FB) return reject(new Error('sdk'));
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: true, version });
      resolve(window.FB);
    };
    if (document.getElementById(SDK_ID)) return;
    const script = document.createElement('script');
    script.id = SDK_ID;
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => {
      sdkPromise = null;
      reject(new Error('sdk'));
    };
    document.body.appendChild(script);
  });
  return sdkPromise;
}

function logSession(event: SignupEvent) {
  const body =
    event.kind === 'finish' || event.kind === 'finish_coexistence'
      ? { event: event.kind, waba_id: event.wabaId, phone_number_id: event.phoneNumberId, business_id: event.businessId }
      : event.kind === 'cancel'
        ? { event: 'cancel', current_step: event.currentStep }
        : { event: 'error', error_code: event.errorCode, error_message: event.errorMessage, session_id: event.sessionId };
  void fetch('/api/whatsapp/embedded-signup/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

export function WhatsAppEmbeddedSignup() {
  const t = useTranslations('Channels.whatsappEs');
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [pin, setPin] = useState('');
  const sessionRef = useRef<SignupEvent | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch('/api/whatsapp/embedded-signup/status', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      setStatus((await res.json()) as Status);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Session events from Meta's popup.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const event = parseSignupMessage(e.origin, e.data);
      if (!event) return;
      sessionRef.current = event;
      logSession(event);
      if (event.kind === 'cancel') {
        setBusy(false);
        toast.message(t('cancelled'));
      } else if (event.kind === 'error') {
        setBusy(false);
        toast.error(t('metaError', { message: event.errorMessage }));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [t]);

  // The FINISH event can arrive a moment after FB.login's callback.
  const waitForFinish = async (): Promise<SignupEvent | null> => {
    for (let i = 0; i < 40; i++) {
      const ev = sessionRef.current;
      if (ev && ev.kind !== 'cancel') return ev;
      await new Promise((r) => setTimeout(r, 250));
    }
    return sessionRef.current;
  };

  const complete = async (code: string, chosen: Flow) => {
    const ev = await waitForFinish();
    if (!ev || ev.kind === 'cancel' || ev.kind === 'error') {
      if (!ev) toast.error(t('noSession'));
      setBusy(false);
      return;
    }
    try {
      const res = await fetch('/api/whatsapp/embedded-signup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          waba_id: ev.wabaId,
          phone_number_id: ev.phoneNumberId,
          business_id: ev.businessId,
          coexistence: ev.kind === 'finish_coexistence' || chosen === 'coexistence',
          pin: chosen === 'new' ? pin : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        displayPhoneNumber?: string | null;
      };
      if (!res.ok) {
        const key = data.error && ERROR_KEYS.has(data.error) ? data.error : 'unknown';
        toast.error(t(`errors.${key}`), { description: data.message });
      } else {
        toast.success(t('connected', { number: data.displayPhoneNumber ?? '' }));
        setFlow(null);
        setPin('');
      }
    } catch {
      toast.error(t('errors.unknown'));
    } finally {
      setBusy(false);
      void load();
    }
  };

  const start = async (chosen: Flow) => {
    if (!status?.appId || !status.configId) return;
    if (chosen === 'new' && !/^\d{6}$/.test(pin)) {
      toast.error(t('pinInvalid'));
      return;
    }
    setBusy(true);
    sessionRef.current = null;
    let fb: FbSdk;
    try {
      fb = await loadFacebookSdk(status.appId, status.graphVersion);
    } catch {
      setBusy(false);
      toast.error(t('sdkFailed'));
      return;
    }
    const extras: Record<string, unknown> =
      chosen === 'coexistence'
        ? { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' }
        : { setup: {}, sessionInfoVersion: '3' };
    // FB.login needs a plain (non-async) callback.
    fb.login(
      (response) => {
        const code = response?.authResponse?.code;
        if (!code) {
          setBusy(false);
          return;
        }
        void complete(code, chosen);
      },
      {
        config_id: status.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras,
      },
    );
  };

  const disconnect = async () => {
    if (!window.confirm(t('disconnectConfirm'))) return;
    setBusy(true);
    try {
      const res = await fetch('/api/whatsapp/config', { method: 'DELETE' });
      if (!res.ok) throw new Error();
      toast.success(t('disconnected'));
    } catch {
      toast.error(t('errors.unknown'));
    } finally {
      setBusy(false);
      void load();
    }
  };

  if (loading && !status) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2 className="text-primary size-6 animate-spin" />
      </div>
    );
  }
  if (!status) {
    return (
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
          <p className="text-sm text-amber-600">{loadFailed ? t('loadFailed') : null}</p>
          <Button type="button" variant="outline" onClick={() => void load()}>
            {t('retry')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const conn = status.connection;
  const connected = conn?.status === 'connected';
  const offboarded = !!conn?.accountEvent && OFFBOARD_EVENTS.has(conn.accountEvent);
  const canStart = status.configured && !busy && !connected;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <MessageCircle className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status.migrationPending && <p className="text-sm text-amber-600">{t('migrationPending')}</p>}
        {!status.configured && <p className="text-sm text-amber-600">{t('notConfigured')}</p>}

        {conn && (
          <div className="space-y-1 rounded-lg border border-border p-3 text-sm">
            <p className="font-medium text-foreground">
              {connected ? t('statusConnected') : t('statusDisconnected')}
            </p>
            <p className="break-all text-muted-foreground">
              {t('numberId', { id: conn.phoneNumberId ?? '—' })} · {t(`mode.${conn.mode}`)}
              {conn.coexistence ? ` · ${t('coexistenceBadge')}` : ''}
            </p>
            {conn.coexistence && conn.historySyncStatus && (
              <p className="text-muted-foreground">{t(`history.${conn.historySyncStatus}`)}</p>
            )}
            {conn.registrationError && (
              <p className="text-amber-600">{t('registrationError', { message: conn.registrationError })}</p>
            )}
            {offboarded && <p className="text-amber-600">{t('offboarded')}</p>}
          </div>
        )}

        {/* Billing: the client pays Meta directly. */}
        <div className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <CreditCard className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <div className="space-y-1">
            <p className="font-medium text-foreground">{t('paymentTitle')}</p>
            <p className="text-muted-foreground">{t('paymentBody')}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <a
                href={WA_MANAGER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
              >
                {t('paymentManager')} <ExternalLink className="size-3" />
              </a>
              <a
                href={PAYMENT_HELP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
              >
                {t('paymentHelp')} <ExternalLink className="size-3" />
              </a>
            </div>
          </div>
        </div>

        {connected ? (
          conn?.mode === 'embedded' ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void disconnect()}>
              {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Unplug className="mr-2 size-4" />}
              {t('disconnect')}
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">{t('manualConnected')}</p>
          )
        ) : (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={!canStart}
                onClick={() => setFlow('new')}
                className={`rounded-lg border p-3 text-left text-sm transition-colors disabled:opacity-50 ${
                  flow === 'new' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50'
                }`}
              >
                <p className="flex items-center gap-2 font-medium text-foreground">
                  <MessageCircle className="size-4 text-primary" />
                  {t('newNumberTitle')}
                </p>
                <p className="mt-1 text-muted-foreground">{t('newNumberDesc')}</p>
              </button>
              <button
                type="button"
                disabled={!canStart}
                onClick={() => setFlow('coexistence')}
                className={`rounded-lg border p-3 text-left text-sm transition-colors disabled:opacity-50 ${
                  flow === 'coexistence' ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/50'
                }`}
              >
                <p className="flex items-center gap-2 font-medium text-foreground">
                  <Smartphone className="size-4 text-primary" />
                  {t('coexistenceTitle')}
                </p>
                <p className="mt-1 text-muted-foreground">{t('coexistenceDesc')}</p>
              </button>
            </div>

            {flow === 'new' && (
              <div className="space-y-1.5">
                <Label htmlFor="wa-es-pin">{t('pinLabel')}</Label>
                <Input
                  id="wa-es-pin"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={6}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="max-w-40"
                />
                <p className="text-xs text-muted-foreground">{t('pinHelp')}</p>
              </div>
            )}

            {flow === 'coexistence' && (
              <div className="flex gap-2 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                <AlertTriangle className="size-4 shrink-0 text-amber-600" />
                <p>{t('coexistenceNote')}</p>
              </div>
            )}

            {flow && (
              <Button type="button" disabled={!canStart} onClick={() => void start(flow)}>
                {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                {t('connect')}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
