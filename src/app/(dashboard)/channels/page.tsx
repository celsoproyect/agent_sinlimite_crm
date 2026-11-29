'use client';

import { Loader2, Lock, PlugZap } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useModuleGate } from '@/hooks/use-module-gate';
import { WidgetSettings } from '@/components/channels/widget-settings';
import { LeadFormSettings } from '@/components/channels/lead-form-settings';
import { TelegramSettings } from '@/components/channels/telegram-settings';
import { InstagramSettings } from '@/components/channels/instagram-settings';
import { MessengerSettings } from '@/components/channels/messenger-settings';
import { useAuth } from '@/hooks/use-auth';
import { isModuleEnabled } from '@/lib/modules';

export default function ChannelsPage() {
  const t = useTranslations('Channels.page');
  const { account, canEditSettings, profileLoading } = useAuth();
  const telegramModule = isModuleEnabled(account?.enabled_modules, 'telegram');
  const instagramModule = isModuleEnabled(account?.enabled_modules, 'instagram');
  const messengerModule = isModuleEnabled(account?.enabled_modules, 'messenger');
  const { ready: moduleReady, loading: moduleGateLoading } = useModuleGate('channels');

  if (moduleGateLoading || !moduleReady || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      </div>
    );
  }

  // Channel setup (widget, forms, Telegram) is account-wide: owners and
  // admins only.
  if (!canEditSettings) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-muted-foreground">
        <Lock className="h-5 w-5" />
        <p className="text-sm">{t('adminOnly')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center gap-3">
        <PlugZap className="h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
      </div>

      <div className="space-y-10 divide-y divide-border">
        {instagramModule && <InstagramSettings />}
        {messengerModule && (
          <div className={instagramModule ? 'pt-8' : undefined}>
            <MessengerSettings />
          </div>
        )}
        <div className={instagramModule || messengerModule ? 'pt-8' : undefined}>
          <WidgetSettings />
        </div>
        <div className="pt-8">
          <LeadFormSettings />
        </div>
        {telegramModule && (
          <div className="pt-8">
            <TelegramSettings />
          </div>
        )}
      </div>
    </div>
  );
}
