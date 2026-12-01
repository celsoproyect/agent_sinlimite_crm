'use client';

// ============================================================
// Onboarding → WhatsApp. With the `whatsapp_embedded_signup` module on,
// the customer connects right here through the shared <WhatsAppConnect>
// (same flow as Canales → WhatsApp). With it off, a short card points to
// Canales. "Siguiente" is always enabled; without a connected number it
// first asks "¿Continuar sin WhatsApp?" (logged as `skipped`, no PII).
// ============================================================

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ArrowLeft, ArrowRight, Loader2 } from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useWhatsAppConnect } from '@/components/whatsapp/use-whatsapp-connect';
import {
  WhatsAppConnect,
  WhatsAppConnectedCard,
  WhatsAppConnectHeader,
  WhatsAppPaymentNotice,
} from '@/components/whatsapp/whatsapp-connect';

export const CHANNELS_WHATSAPP_URL = '/channels?tab=whatsapp';
export const MANUAL_CONNECTION_URL = '/channels?tab=whatsapp&manual=1';

/** "Siguiente": straight on when connected, else ask first. */
export function nextAction(connected: boolean): 'next' | 'confirm' {
  return connected ? 'next' : 'confirm';
}

export interface OnboardingWhatsAppStepProps {
  /** Module `whatsapp_embedded_signup` is on for the account. */
  embeddedSignup: boolean;
  /** /api/onboarding's whatsapp_connected (any connection mode). */
  alreadyConnected: boolean;
  backDisabled: boolean;
  onBack: () => void;
  onNext: () => void;
  /** Refresh the wizard's status after a connection. */
  onConnected: () => void;
}

export function OnboardingWhatsAppStep(props: OnboardingWhatsAppStepProps) {
  return props.embeddedSignup ? <EmbeddedStep {...props} /> : <SimpleStep {...props} />;
}

function EmbeddedStep({ alreadyConnected, backDisabled, onBack, onNext, onConnected }: OnboardingWhatsAppStepProps) {
  const t = useTranslations('Onboarding.whatsapp');
  const wa = useWhatsAppConnect('onboarding');
  const connectRef = useRef<HTMLDivElement>(null);

  const justConnected = wa.phase === 'connected';
  useEffect(() => {
    if (justConnected) onConnected();
  }, [justConnected, onConnected]);

  // The status route answers 403 when the module is off for this account.
  if (wa.moduleDisabled) {
    return <SimpleStep embeddedSignup={false} alreadyConnected={alreadyConnected} {...{ backDisabled, onBack, onNext, onConnected }} />;
  }

  const connected = wa.isConnected || (!wa.status && alreadyConnected);

  let body: ReactNode;
  if (wa.loading && !wa.status) {
    body = (
      <div className="flex min-h-48 items-center justify-center" aria-busy="true">
        <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
      </div>
    );
  } else if (!wa.status) {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4 text-sm">
        <p className="text-foreground">{t('loadFailed')}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void wa.reload()}>
          {t('retry')}
        </Button>
      </div>
    );
  } else {
    body = <WhatsAppConnect controller={wa} />;
  }

  return (
    <WhatsAppStepFrame
      connected={connected}
      showManualLink={!connected}
      backDisabled={backDisabled}
      onBack={onBack}
      onNext={onNext}
      onSkip={() => wa.track('skipped')}
      onConnectNow={() => {
        const button = connectRef.current?.querySelector<HTMLButtonElement>('[data-action="connect"]');
        button?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        button?.focus({ preventScroll: true });
      }}
    >
      <div ref={connectRef}>{body}</div>
    </WhatsAppStepFrame>
  );
}

function SimpleStep({ alreadyConnected, backDisabled, onBack, onNext }: OnboardingWhatsAppStepProps) {
  const t = useTranslations('Onboarding.whatsapp');
  return (
    <WhatsAppStepFrame
      connected={alreadyConnected}
      showManualLink={false}
      backDisabled={backDisabled}
      onBack={onBack}
      onNext={onNext}
    >
      {alreadyConnected ? (
        <div className="space-y-4">
          <WhatsAppConnectedCard number={{ displayPhoneNumber: null, verifiedName: null }} />
          <WhatsAppPaymentNotice />
        </div>
      ) : (
        <div className="space-y-3" data-variant="module-off">
          <p className="text-sm text-foreground">{t('moduleOff')}</p>
          <Link href={CHANNELS_WHATSAPP_URL} className={buttonVariants({ variant: 'outline' })}>
            {t('open')}
          </Link>
        </div>
      )}
    </WhatsAppStepFrame>
  );
}

/** Header, body, footer texts and the Atrás/Siguiente row with the skip dialog. */
export function WhatsAppStepFrame({
  connected,
  showManualLink,
  backDisabled,
  onBack,
  onNext,
  onSkip,
  onConnectNow,
  children,
}: {
  connected: boolean;
  showManualLink: boolean;
  backDisabled: boolean;
  onBack: () => void;
  onNext: () => void;
  onSkip?: () => void;
  onConnectNow?: () => void;
  children: ReactNode;
}) {
  const t = useTranslations('Onboarding.whatsapp');
  const tNav = useTranslations('Onboarding');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const next = () => {
    if (nextAction(connected) === 'next') onNext();
    else setConfirmOpen(true);
  };

  return (
    <div data-step="whatsapp" data-connected={connected || undefined}>
      <div className="mb-6">
        <WhatsAppConnectHeader as="h2" />
      </div>

      {children}

      <div className="mt-6 space-y-2 text-xs text-muted-foreground">
        {showManualLink && (
          <p>
            <Link href={MANUAL_CONNECTION_URL} className="text-primary underline-offset-2 hover:underline">
              {t('manualLink')}
            </Link>
          </p>
        )}
        {!connected && <p>{t('later')}</p>}
      </div>

      <div className="mt-6 flex justify-between gap-2">
        <Button variant="outline" onClick={onBack} disabled={backDisabled}>
          <ArrowLeft className="size-4" /> {tNav('back')}
        </Button>
        <Button variant={connected ? 'default' : 'outline'} onClick={next} data-action="next">
          {tNav('next')} <ArrowRight className="size-4" />
        </Button>
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t('skipTitle')}</DialogTitle>
            <DialogDescription>{t('skipBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="outline"
              onClick={() => {
                setConfirmOpen(false);
                onSkip?.();
                onNext();
              }}
            >
              {t('continueWithout')}
            </Button>
            <Button
              onClick={() => {
                setConfirmOpen(false);
                onConnectNow?.();
              }}
            >
              {t('connectNow')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
