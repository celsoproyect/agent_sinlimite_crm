'use client';

// ============================================================
// <WhatsAppConnect> — "Conecta tu WhatsApp", shared by onboarding and
// Canales → WhatsApp. The logic lives in useWhatsAppConnect (one Embedded
// Signup flow); this file is only what the customer sees:
//
//   idle        option cards (radio group) + "ten a mano" + button
//   opening     button spinner "Abriendo Meta…" (popup blocked → error)
//   processing  the checklist turns into ticking steps (same box, no jump)
//   connected   green card: number, display name, "¡Listo!" + payment notice
//   cancelled   neutral note (with a hint for the step Meta reports)
//   error       one human message per case + "Reintentar"
//
// WhatsAppConnectView is presentational (props only) so every state can be
// rendered in tests.
// ============================================================

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Circle,
  CreditCard,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  Loader2,
  MessageSquareText,
  PhoneIncoming,
  Smartphone,
  UserRound,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import {
  connectOptions,
  formatPhoneNumber,
  nextOption,
  PROCESSING_STEPS,
  type CancelHint,
  type ConnectOption,
  type ConnectPhase,
  type FailureKind,
} from '@/lib/whatsapp/signup-ui';

import type { ConnectedNumber, WhatsAppConnectController } from './use-whatsapp-connect';
import { WhatsAppGlyph, WhatsAppGlyphMask } from './whatsapp-glyph';

export const WA_MANAGER_URL = 'https://business.facebook.com/wa/manage/home/';
const PAYMENT_HELP_URL = 'https://www.facebook.com/business/help/488291839463771';
/** After this long in "Abriendo Meta…", offer a way out (a window that never opened). */
const OPENING_HELP_MS = 8000;

/** Title row with the official glyph (32px, never bigger than the title). */
export function WhatsAppConnectHeader({ as: Tag = 'h2' }: { as?: 'h1' | 'h2' | 'h3' }) {
  const t = useTranslations('WhatsAppConnect');
  return (
    <div className="flex items-start gap-3">
      <WhatsAppGlyph size={32} alt="" className="mt-0.5 size-8 shrink-0" />
      <div className="min-w-0">
        <Tag className="text-xl font-semibold text-foreground">{t('title')}</Tag>
        <p className="mt-1 text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>
    </div>
  );
}

/** The client pays Meta directly: without a payment method, no templates. */
export function WhatsAppPaymentNotice() {
  const t = useTranslations('WhatsAppConnect.payment');
  return (
    <div className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <CreditCard className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <p className="font-medium text-foreground">{t('title')}</p>
        <p className="text-muted-foreground">{t('body')}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <a
            href={WA_MANAGER_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
          >
            {t('manager')} <ExternalLink className="size-3" aria-hidden="true" />
          </a>
          <a
            href={PAYMENT_HELP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
          >
            {t('help')} <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>
  );
}

export function WhatsAppConnectedCard({ number }: { number: ConnectedNumber }) {
  const t = useTranslations('WhatsAppConnect.connected');
  const formatted = formatPhoneNumber(number.displayPhoneNumber);
  return (
    <div
      role="status"
      data-state="connected"
      className="flex items-start gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 sm:p-5"
    >
      <CheckCircle2 className="size-10 shrink-0 text-emerald-600" aria-hidden="true" />
      <div className="min-w-0 space-y-1">
        <p className="text-lg font-semibold break-words text-foreground">{formatted ?? t('noNumber')}</p>
        {number.verifiedName && <p className="text-sm break-words text-muted-foreground">{number.verifiedName}</p>}
        <p className="pt-1 text-sm text-foreground">{t('ready')}</p>
      </div>
    </div>
  );
}

export interface WhatsAppConnectViewProps {
  configured: boolean;
  coexistenceEnabled: boolean;
  option: ConnectOption;
  pin: string;
  pinError: boolean;
  phase: ConnectPhase;
  processingStep: number;
  failure: FailureKind | null;
  cancelHint: CancelHint | null;
  /** Set when the account has a connected number (just now or before). */
  connected: ConnectedNumber | null;
  /** Rendered under the green card (Canales: details + disconnect). */
  connectedExtra?: ReactNode;
  onChooseOption: (option: ConnectOption) => void;
  onPinChange: (pin: string) => void;
  onConnect: () => void;
  onRetry: () => void;
}

export function WhatsAppConnectView(props: WhatsAppConnectViewProps) {
  const t = useTranslations('WhatsAppConnect');
  const ids = useId();
  const { phase, option, coexistenceEnabled, configured } = props;

  if (props.connected) {
    return (
      <div className="space-y-4" data-phase="connected">
        <WhatsAppConnectedCard number={props.connected} />
        {props.connectedExtra}
        <WhatsAppPaymentNotice />
      </div>
    );
  }

  const busy = phase === 'opening' || phase === 'processing';
  const legendId = `${ids}-legend`;
  const pinId = `${ids}-pin`;

  return (
    <div className="space-y-5" data-phase={phase}>
      {!configured && (
        <p className="flex gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-foreground">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
          {t('notConfigured')}
        </p>
      )}

      <div className="space-y-2">
        <p id={legendId} className="text-sm font-medium text-foreground">
          {t('chooseLegend')}
        </p>
        <OptionCards
          labelledBy={legendId}
          value={option}
          coexistenceEnabled={coexistenceEnabled}
          disabled={busy}
          onChange={props.onChooseOption}
        />
      </div>

      {option === 'new' && (
        <div className="space-y-1.5">
          <Label htmlFor={pinId}>{t('pinLabel')}</Label>
          <PinInput
            id={pinId}
            value={props.pin}
            disabled={busy}
            invalid={props.pinError}
            describedBy={`${pinId}-help`}
            onChange={props.onPinChange}
          />
          <p id={`${pinId}-help`} className={cn('text-xs', props.pinError ? 'text-destructive' : 'text-muted-foreground')}>
            {props.pinError ? t('pinInvalid') : t('pinHelp')}
          </p>
        </div>
      )}

      {option === 'coexistence' && coexistenceEnabled && (
        <p className="flex gap-2 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
          <Info className="size-4 shrink-0 text-primary" aria-hidden="true" />
          {t('coexistenceNote')}
        </p>
      )}

      {/* One box: the checklist, then the same box ticks the steps (no jump). */}
      {phase === 'processing' ? (
        <ProcessingSteps step={props.processingStep} />
      ) : (
        <BeforeYouStart showNumber={option === 'new'} />
      )}

      <div aria-live="polite" className="empty:hidden">
        {phase === 'cancelled' && <CancelledNote hint={props.cancelHint} />}
        {phase === 'error' && props.failure && (
          <FailureNote kind={props.failure} coexistenceEnabled={coexistenceEnabled} onRetry={props.onRetry} />
        )}
      </div>

      <ConnectButton
        phase={phase}
        disabled={!configured || busy}
        onConnect={props.onConnect}
        onReset={props.onRetry}
      />
    </div>
  );
}

/** 6-digit PIN, hidden by default, with a show/hide toggle. */
export function PinInput({
  id,
  value,
  disabled,
  invalid,
  describedBy,
  onChange,
}: {
  id: string;
  value: string;
  disabled: boolean;
  invalid: boolean;
  describedBy: string;
  onChange: (pin: string) => void;
}) {
  const t = useTranslations('WhatsAppConnect');
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative max-w-44">
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        maxLength={6}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.value)}
        className="pr-10 tracking-widest"
        data-field="pin"
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        disabled={disabled}
        aria-label={visible ? t('pinHide') : t('pinShow')}
        aria-pressed={visible}
        aria-controls={id}
        data-action="toggle-pin"
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        {visible ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
      </button>
    </div>
  );
}

function OptionCards({
  labelledBy,
  value,
  coexistenceEnabled,
  disabled,
  onChange,
}: {
  labelledBy: string;
  value: ConnectOption;
  coexistenceEnabled: boolean;
  disabled: boolean;
  onChange: (option: ConnectOption) => void;
}) {
  const t = useTranslations('WhatsAppConnect');
  const refs = useRef<Partial<Record<ConnectOption, HTMLDivElement | null>>>({});
  const options = connectOptions(coexistenceEnabled);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const next = nextOption(options, value, e.key);
    if (!next) return;
    e.preventDefault();
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-labelledby={labelledBy} onKeyDown={onKeyDown} className="grid gap-3 md:grid-cols-2">
      {options.map(({ value: v, disabled: off }) => {
        const selected = v === value;
        const unavailable = off || disabled;
        const Icon = v === 'coexistence' ? Smartphone : PhoneIncoming;
        const select = () => {
          if (!unavailable) onChange(v);
        };
        return (
          <div
            key={v}
            ref={(el) => {
              refs.current[v] = el;
            }}
            role="radio"
            aria-checked={selected}
            aria-disabled={unavailable || undefined}
            aria-describedby={`${labelledBy}-${v}-desc`}
            tabIndex={selected && !disabled ? 0 : -1}
            data-option={v}
            onClick={select}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                select();
              }
            }}
            className={cn(
              'relative flex h-full flex-col gap-1.5 rounded-xl border bg-card p-4 text-left text-sm transition-colors outline-none',
              'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:border-ring',
              selected ? 'border-primary ring-1 ring-primary' : 'border-border',
              off ? 'cursor-not-allowed opacity-60' : disabled ? 'cursor-default' : 'cursor-pointer hover:bg-muted/50',
            )}
          >
            <div className="flex items-start gap-2 pr-7">
              <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="font-medium text-foreground">{t(`options.${v}.title`)}</span>
            </div>
            {v === 'coexistence' && (
              <span
                className={cn(
                  'w-fit rounded-full px-2 py-0.5 text-xs font-medium',
                  off ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary',
                )}
              >
                {off ? t('comingSoon') : t('recommended')}
              </span>
            )}
            <span id={`${labelledBy}-${v}-desc`} className="text-muted-foreground">
              {t(`options.${v}.description`)}
              {v === 'coexistence' && off ? ` ${t('comingSoonNote')}` : ''}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-3 right-3 flex size-5 items-center justify-center rounded-full border',
                selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
              )}
            >
              {selected && <Check className="size-3.5" />}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function BeforeYouStart({ showNumber }: { showNumber: boolean }) {
  const t = useTranslations('WhatsAppConnect.before');
  const items: { key: string; Icon: typeof UserRound }[] = [
    { key: 'facebook', Icon: UserRound },
    ...(showNumber ? [{ key: 'number', Icon: MessageSquareText }] : []),
    { key: 'payment', Icon: CreditCard },
  ];
  return (
    <div className="rounded-lg border border-border bg-muted/30 p-4" data-box="before">
      <p className="text-sm font-medium text-foreground">{t('title')}</p>
      <ul className="mt-2 space-y-2 text-sm text-muted-foreground">
        {items.map(({ key, Icon }) => (
          <li key={key} className="flex gap-2">
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{t(key)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ProcessingSteps({ step }: { step: number }) {
  const t = useTranslations('WhatsAppConnect.processing');
  return (
    <div className="rounded-lg border border-primary/40 bg-primary/5 p-4" data-box="processing" role="status">
      <p className="flex items-center gap-2 text-sm font-medium text-foreground">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
        {t('title')}
      </p>
      <ol className="mt-2 space-y-2 text-sm">
        {PROCESSING_STEPS.map((key, i) => {
          const done = i < step;
          const active = i === step;
          return (
            <li
              key={key}
              data-step={key}
              data-status={done ? 'done' : active ? 'active' : 'pending'}
              className={cn('flex items-center gap-2', done || active ? 'text-foreground' : 'text-muted-foreground')}
            >
              {done ? (
                <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
              ) : active ? (
                <Loader2 className="size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
              ) : (
                <Circle className="size-4 shrink-0" aria-hidden="true" />
              )}
              <span>{t(key)}</span>
              {done && <span className="sr-only">{t('done')}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function CancelledNote({ hint }: { hint: CancelHint | null }) {
  const t = useTranslations('WhatsAppConnect');
  return (
    <div className="flex gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm" data-note="cancelled">
      <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="space-y-1">
        <p className="text-foreground">{t('cancelled')}</p>
        {hint && <p className="text-muted-foreground">{t(`cancelHints.${hint}`)}</p>}
      </div>
    </div>
  );
}

function FailureNote({
  kind,
  coexistenceEnabled,
  onRetry,
}: {
  kind: FailureKind;
  coexistenceEnabled: boolean;
  onRetry: () => void;
}) {
  const t = useTranslations('WhatsAppConnect');
  // Don't point at the "Ya uso WhatsApp Business" card while it's disabled.
  const key = kind === 'already_on_whatsapp' && !coexistenceEnabled ? 'already_on_whatsapp_soon' : kind;
  return (
    <div
      role="alert"
      data-error={kind}
      className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm sm:flex-row sm:items-start sm:justify-between"
    >
      <p className="flex gap-2 text-foreground">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        {t(`errors.${key}`)}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry} className="shrink-0 self-start">
        {t('retry')}
      </Button>
    </div>
  );
}

function ConnectButton({
  phase,
  disabled,
  onConnect,
  onReset,
}: {
  phase: ConnectPhase;
  disabled: boolean;
  onConnect: () => void;
  onReset: () => void;
}) {
  const t = useTranslations('WhatsAppConnect');
  const [stuckFlag, setStuck] = useState(false);
  useEffect(() => {
    if (phase !== 'opening') return;
    const timer = setTimeout(() => setStuck(true), OPENING_HELP_MS);
    return () => {
      clearTimeout(timer);
      setStuck(false);
    };
  }, [phase]);
  const stuck = stuckFlag && phase === 'opening';

  const working = phase === 'opening' || phase === 'processing';
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="lg"
        disabled={disabled}
        aria-busy={working || undefined}
        onClick={onConnect}
        className="h-11 w-full px-5 text-base md:w-auto"
        data-action="connect"
      >
        {working ? (
          <Loader2 className="size-5 animate-spin" aria-hidden="true" />
        ) : (
          <WhatsAppGlyphMask className="size-5" />
        )}
        {phase === 'opening' ? t('opening') : phase === 'processing' ? t('processing.button') : t('connect')}
      </Button>
      {/* Same line either way, so nothing below moves. */}
      <p className="text-xs text-muted-foreground">
        {stuck ? (
          <>
            {t('openingHelp')}{' '}
            <button type="button" onClick={onReset} className="text-primary underline-offset-2 hover:underline">
              {t('openingReset')}
            </button>
          </>
        ) : (
          t('secureNote')
        )}
      </p>
    </div>
  );
}

/** The shared flow wired to the hook. */
export function WhatsAppConnect({
  controller,
  connectedExtra,
}: {
  controller: WhatsAppConnectController;
  connectedExtra?: ReactNode;
}) {
  const c = controller;
  return (
    <WhatsAppConnectView
      configured={!!c.status?.configured}
      coexistenceEnabled={!!c.status?.coexistenceEnabled}
      option={c.option}
      pin={c.pin}
      pinError={c.pinError}
      phase={c.phase}
      processingStep={c.processingStep}
      failure={c.failure}
      cancelHint={c.cancelHint}
      connected={c.connectedNumber}
      connectedExtra={connectedExtra}
      onChooseOption={c.chooseOption}
      onPinChange={c.setPin}
      onConnect={c.start}
      onRetry={c.reset}
    />
  );
}
