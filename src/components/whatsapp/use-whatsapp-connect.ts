'use client';

// ============================================================
// useWhatsAppConnect — the one Embedded Signup flow (module
// `whatsapp_embedded_signup`, migration 087) used by onboarding and by
// Canales → WhatsApp through <WhatsAppConnect>.
//
// "Conectar con WhatsApp" opens Meta's Embedded Signup v4 with the
// Facebook JS SDK (config_id = META_WA_ES_CONFIG_ID), either for a NEW
// number (6-digit PIN first, the number gets registered) or for a number
// that stays on the WhatsApp Business app (Coexistence, never registered;
// only while WHATSAPP_COEXISTENCE_ENABLED is on). Meta posts
// WA_EMBEDDED_SIGNUP events to this window; each one is logged through
// /session, and the code + ids go to /complete, which does everything else
// server side. Tokens never reach the browser.
//
// Funnel metrics (no personal data) go to /session as UI events.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';

import { parseSignupMessage, type SignupEvent } from '@/lib/whatsapp/embedded-signup-events';
import {
  cancelHint as hintForStep,
  classifyFailure,
  initialOption,
  isValidPin,
  looksLikePopupBlocked,
  outcomeAfterCode,
  sanitizePin,
  type CancelHint,
  type ConnectOption,
  type ConnectPhase,
  type FailureKind,
} from '@/lib/whatsapp/signup-ui';

export type ConnectSurface = 'onboarding' | 'channels';

export interface WhatsAppConnection {
  phoneNumberId: string | null;
  wabaId: string | null;
  status: 'connected' | 'disconnected';
  connectedAt: string | null;
  registrationError: string | null;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  mode: 'manual' | 'embedded' | 'direct';
  coexistence: boolean;
  historySyncStatus: string | null;
  accountEvent: string | null;
}

export interface WhatsAppConnectStatus {
  configured: boolean;
  appId: string | null;
  configId: string | null;
  graphVersion: string;
  coexistenceEnabled: boolean;
  migrationPending: boolean;
  connection: WhatsAppConnection | null;
}

export interface ConnectedNumber {
  displayPhoneNumber: string | null;
  verifiedName: string | null;
}

type UiEvent = 'step_viewed' | 'option_chosen' | 'connect_clicked' | 'popup_blocked' | 'meta_incomplete' | 'skipped';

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
const SESSION_URL = '/api/whatsapp/embedded-signup/session';
/** "Activando el agente" stays on screen this long before the success card. */
const ACTIVATING_MS = 700;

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

function postSession(body: Record<string, unknown>) {
  void fetch(SESSION_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

function logMetaEvent(event: SignupEvent) {
  postSession(
    event.kind === 'finish' || event.kind === 'finish_coexistence'
      ? { event: event.kind, waba_id: event.wabaId, phone_number_id: event.phoneNumberId, business_id: event.businessId }
      : event.kind === 'cancel'
        ? { event: 'cancel', current_step: event.currentStep }
        : { event: 'error', error_code: event.errorCode, error_message: event.errorMessage, session_id: event.sessionId },
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useWhatsAppConnect(surface: ConnectSurface) {
  const [status, setStatus] = useState<WhatsAppConnectStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [moduleDisabled, setModuleDisabled] = useState(false);
  const [option, setOption] = useState<ConnectOption>('new');
  const [pin, setPinState] = useState('');
  const [pinError, setPinError] = useState(false);
  const [phase, setPhase] = useState<ConnectPhase>('idle');
  const [processingStep, setProcessingStep] = useState(0);
  const [failure, setFailure] = useState<FailureKind | null>(null);
  const [cancelHint, setCancelHint] = useState<CancelHint | null>(null);
  const [result, setResult] = useState<ConnectedNumber | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const metaEventRef = useRef<SignupEvent | null>(null);
  const phaseRef = useRef<ConnectPhase>('idle');
  const optionTouched = useRef(false);

  const go = useCallback((next: ConnectPhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const track = useCallback(
    (event: UiEvent, chosen?: ConnectOption) => postSession({ event, surface, option: chosen }),
    [surface],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch('/api/whatsapp/embedded-signup/status', { cache: 'no-store' });
      if (res.status === 403) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (body.error === 'module_disabled') {
          setModuleDisabled(true);
          return null;
        }
      }
      if (!res.ok) throw new Error(String(res.status));
      const next = (await res.json()) as WhatsAppConnectStatus;
      setModuleDisabled(false);
      setStatus(next);
      // The flag decides the default until the customer picks one.
      if (!optionTouched.current) setOption(initialOption(next.coexistenceEnabled));
      return next;
    } catch {
      setLoadFailed(true);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Step viewed, once per mount.
  useEffect(() => {
    track('step_viewed');
  }, [track]);

  // Preload the SDK so the click opens Meta's window synchronously (a
  // window opened after an await is what browsers block).
  const canPreload = !!status?.configured && status.connection?.status !== 'connected';
  const appId = status?.appId;
  const graphVersion = status?.graphVersion;
  useEffect(() => {
    if (canPreload && appId && graphVersion) loadFacebookSdk(appId, graphVersion).catch(() => undefined);
  }, [canPreload, appId, graphVersion]);

  // Session events from Meta's window.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const event = parseSignupMessage(e.origin, e.data);
      if (!event) return;
      metaEventRef.current = event;
      logMetaEvent(event);
      if (phaseRef.current !== 'opening') return;
      if (event.kind === 'cancel') {
        setCancelHint(hintForStep(event.currentStep));
        go('cancelled');
      } else if (event.kind === 'error') {
        console.warn('[whatsapp] Meta signup error:', event.errorCode, event.errorMessage);
        setFailure(classifyFailure({ metaCode: event.errorCode, message: event.errorMessage }));
        go('error');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [go]);

  // The FINISH event can arrive a moment after FB.login's callback.
  const waitForFinish = async (): Promise<SignupEvent | null> => {
    for (let i = 0; i < 40; i++) {
      const ev = metaEventRef.current;
      if (ev) return ev;
      await sleep(250);
    }
    return metaEventRef.current;
  };

  const fail = (kind: FailureKind) => {
    setFailure(kind);
    go('error');
  };

  const complete = async (code: string, chosen: ConnectOption) => {
    go('processing');
    setProcessingStep(0);
    const ev = await waitForFinish();
    const outcome = outcomeAfterCode(ev);
    if (outcome.kind === 'cancelled') {
      setCancelHint(outcome.hint);
      go('cancelled');
      return;
    }
    if (outcome.kind === 'error') {
      if (!ev) {
        // Usually Meta's "Continuar con tu configuración anterior": a code
        // but none of the steps, so there is no WABA/number to connect.
        console.warn('[whatsapp] Meta returned a code but no FINISH event');
        track('meta_incomplete', chosen);
      }
      fail(outcome.failure);
      return;
    }
    if (ev?.kind !== 'finish' && ev?.kind !== 'finish_coexistence') return; // narrowed by outcomeAfterCode
    setProcessingStep(1);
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
        meta_code?: number | null;
        message?: string;
        displayPhoneNumber?: string | null;
        verifiedName?: string | null;
      };
      if (!res.ok) {
        console.warn('[whatsapp] connection failed:', data.error, data.meta_code, data.message);
        fail(classifyFailure({ error: data.error, metaCode: data.meta_code, message: data.message }));
        void load();
        return;
      }
      setProcessingStep(2);
      await sleep(ACTIVATING_MS);
      setResult({ displayPhoneNumber: data.displayPhoneNumber ?? null, verifiedName: data.verifiedName ?? null });
      setPinState('');
      go('connected');
      void load();
    } catch (err) {
      console.warn('[whatsapp] connection request failed:', err);
      fail('generic');
    }
  };

  const openMeta = (fb: FbSdk, chosen: ConnectOption, configId: string) => {
    const startedAt = Date.now();
    const extras: Record<string, unknown> =
      chosen === 'coexistence'
        ? { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' }
        : { setup: {}, sessionInfoVersion: '3' };
    // FB.login needs a plain (non-async) callback.
    fb.login(
      (response) => {
        const code = response?.authResponse?.code;
        if (code) {
          void complete(code, chosen);
          return;
        }
        if (phaseRef.current !== 'opening') return; // Meta's CANCEL/ERROR already handled it.
        if (looksLikePopupBlocked(Date.now() - startedAt, !!metaEventRef.current)) {
          track('popup_blocked', chosen);
          fail('popup_blocked');
        } else {
          setCancelHint(null);
          go('cancelled');
        }
      },
      { config_id: configId, response_type: 'code', override_default_response_type: true, extras },
    );
  };

  const start = () => {
    if (!status?.appId || !status.configId || !status.configured) return;
    if (phaseRef.current === 'opening' || phaseRef.current === 'processing') return;
    const chosen = option === 'coexistence' && !status.coexistenceEnabled ? 'new' : option;
    if (chosen === 'new' && !isValidPin(pin)) {
      setPinError(true);
      return;
    }
    track('connect_clicked', chosen);
    setFailure(null);
    setCancelHint(null);
    metaEventRef.current = null;
    go('opening');
    const configId = status.configId;
    // Synchronous when preloaded, so the browser lets the window open.
    if (window.FB) {
      openMeta(window.FB, chosen, configId);
      return;
    }
    loadFacebookSdk(status.appId, status.graphVersion).then(
      (fb) => openMeta(fb, chosen, configId),
      () => fail('sdk_failed'),
    );
  };

  /** Back to the start after a cancel or an error (or a window that never opened). */
  const reset = () => {
    setFailure(null);
    setCancelHint(null);
    go('idle');
  };

  const chooseOption = (next: ConnectOption) => {
    if (next === 'coexistence' && !status?.coexistenceEnabled) return;
    optionTouched.current = true;
    if (next !== option) track('option_chosen', next);
    setOption(next);
    setPinError(false);
  };

  const setPin = (value: string) => {
    setPinState(sanitizePin(value));
    setPinError(false);
  };

  /** Canales only: DELETE the connection. Returns whether it worked. */
  const disconnect = async (): Promise<boolean> => {
    setDisconnecting(true);
    try {
      const res = await fetch('/api/whatsapp/config', { method: 'DELETE' });
      if (!res.ok) throw new Error();
      setResult(null);
      go('idle');
      return true;
    } catch {
      return false;
    } finally {
      setDisconnecting(false);
      void load();
    }
  };

  const connection = status?.connection ?? null;
  const isConnected = phase === 'connected' || connection?.status === 'connected';
  const connectedNumber: ConnectedNumber | null = isConnected
    ? {
        displayPhoneNumber: result?.displayPhoneNumber ?? connection?.displayPhoneNumber ?? null,
        verifiedName: result?.verifiedName ?? connection?.verifiedName ?? null,
      }
    : null;

  return {
    surface,
    status,
    connection,
    loading,
    loadFailed,
    moduleDisabled,
    reload: load,
    option,
    chooseOption,
    pin,
    setPin,
    pinError,
    phase,
    processingStep,
    failure,
    cancelHint,
    isConnected,
    connectedNumber,
    start,
    reset,
    disconnect,
    disconnecting,
    track,
  };
}

export type WhatsAppConnectController = ReturnType<typeof useWhatsAppConnect>;
