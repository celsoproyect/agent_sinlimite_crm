'use client';

// ============================================================
// WhatsAppEmbeddedSignup — Canales → WhatsApp (module
// `whatsapp_embedded_signup`, migration 087).
//
// The connect flow itself is the shared <WhatsAppConnect> (same one as
// onboarding: src/components/whatsapp/). This card adds what only Canales
// needs: the migration notice, the connection details (number id, mode,
// Coexistence history sync, registration/offboard problems), a shortcut to
// finish the agent ("Configurar mi agente", the green card asks for it) and
// "Desconectar" for numbers connected through Embedded Signup.
// ============================================================

import Link from 'next/link';
import { toast } from 'sonner';
import { Bot, Loader2, Unplug } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useWhatsAppConnect, type WhatsAppConnection } from '@/components/whatsapp/use-whatsapp-connect';
import { WhatsAppConnect } from '@/components/whatsapp/whatsapp-connect';
import { WhatsAppGlyph } from '@/components/whatsapp/whatsapp-glyph';

const OFFBOARD_EVENTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED', 'ACCOUNT_DELETED']);

function ConnectionDetails({ conn }: { conn: WhatsAppConnection }) {
  const t = useTranslations('Channels.whatsappEs');
  const connected = conn.status === 'connected';
  const offboarded = !!conn.accountEvent && OFFBOARD_EVENTS.has(conn.accountEvent);
  return (
    <div className="space-y-1 rounded-lg border border-border p-3 text-sm">
      <p className="font-medium text-foreground">{connected ? t('statusConnected') : t('statusDisconnected')}</p>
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
  );
}

export function WhatsAppEmbeddedSignup() {
  const t = useTranslations('Channels.whatsappEs');
  const wa = useWhatsAppConnect('channels');
  const { status, connection: conn } = wa;

  if (wa.moduleDisabled) return null;

  if (wa.loading && !status) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    );
  }
  if (!status) {
    return (
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
          <p className="text-sm text-amber-600">{wa.loadFailed ? t('loadFailed') : null}</p>
          <Button type="button" variant="outline" onClick={() => void wa.reload()}>
            {t('retry')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const disconnect = async () => {
    if (!window.confirm(t('disconnectConfirm'))) return;
    if (await wa.disconnect()) toast.success(t('disconnected'));
    else toast.error(t('errors.unknown'));
  };

  const connectedExtra = conn ? (
    <div className="space-y-3">
      <ConnectionDetails conn={conn} />
      <Link href="/settings?tab=ai-agent" className={buttonVariants({ variant: 'default' })} data-action="configure-agent">
        <Bot className="size-4" /> {t('configureAgent')}
      </Link>
      {conn.mode === 'embedded' ? (
        <Button type="button" variant="outline" disabled={wa.disconnecting} onClick={() => void disconnect()}>
          {wa.disconnecting ? <Loader2 className="size-4 animate-spin" /> : <Unplug className="size-4" />}
          {t('disconnect')}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">{t('manualConnected')}</p>
      )}
    </div>
  ) : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <WhatsAppGlyph size={20} alt="" className="size-5 shrink-0" />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {status.migrationPending && <p className="text-sm text-amber-600">{t('migrationPending')}</p>}
        {/* A number that was connected and dropped (offboarded, failed registration). */}
        {conn && !wa.isConnected && <ConnectionDetails conn={conn} />}
        <WhatsAppConnect controller={wa} connectedExtra={connectedExtra} />
      </CardContent>
    </Card>
  );
}
