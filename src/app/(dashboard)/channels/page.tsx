'use client';

// Canales: one tab per channel, in this order: WhatsApp, Instagram,
// Facebook, Web (sub-tabs Widget web / Formulario web) and Telegram.
// Tabs whose module is off are hidden. `?tab=whatsapp|instagram|facebook|
// web|telegram` picks one, and the OAuth returns (?instagram=, ?messenger=)
// land on their own tab.

import { useEffect, useMemo, useState } from 'react';
import { Globe, Loader2, Lock, MessageCircle, PlugZap, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useModuleGate } from '@/hooks/use-module-gate';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { WidgetSettings } from '@/components/channels/widget-settings';
import { LeadFormSettings } from '@/components/channels/lead-form-settings';
import { TelegramSettings } from '@/components/channels/telegram-settings';
import { InstagramSettings } from '@/components/channels/instagram-settings';
import { MessengerSettings } from '@/components/channels/messenger-settings';
import { WhatsAppEmbeddedSignup } from '@/components/channels/whatsapp-embedded-signup';
import { WhatsAppConfig } from '@/components/settings/whatsapp-config';
import { useAuth } from '@/hooks/use-auth';
import { isModuleEnabled } from '@/lib/modules';

type ChannelTab = 'whatsapp' | 'instagram' | 'facebook' | 'web' | 'telegram';
type WebTab = 'widget' | 'form';

interface RequestedTab {
  tab: ChannelTab | null;
  web: WebTab | null;
  /** `?tab=whatsapp&manual=1` opens "Conexión manual (avanzado)" (link from onboarding). */
  manual: boolean;
}

function tabFromUrl(): RequestedTab {
  if (typeof window === 'undefined') return { tab: null, web: null, manual: false };
  const p = new URLSearchParams(window.location.search);
  if (p.has('instagram')) return { tab: 'instagram', web: null, manual: false };
  if (p.has('messenger')) return { tab: 'facebook', web: null, manual: false };
  const raw = p.get('tab');
  if (raw === 'widget' || raw === 'form') return { tab: 'web', web: raw, manual: false };
  const tabs: ChannelTab[] = ['whatsapp', 'instagram', 'facebook', 'web', 'telegram'];
  const tab = tabs.includes(raw as ChannelTab) ? (raw as ChannelTab) : null;
  return { tab, web: null, manual: tab === 'whatsapp' && p.get('manual') === '1' };
}

export default function ChannelsPage() {
  const t = useTranslations('Channels.page');
  const { account, canEditSettings, profileLoading } = useAuth();
  const modules = account?.enabled_modules;
  const telegramModule = isModuleEnabled(modules, 'telegram');
  const instagramModule = isModuleEnabled(modules, 'instagram');
  const messengerModule = isModuleEnabled(modules, 'messenger');
  const embeddedSignupModule = isModuleEnabled(modules, 'whatsapp_embedded_signup');
  const { ready: moduleReady, loading: moduleGateLoading } = useModuleGate('channels');

  const visible = useMemo(() => {
    const list: ChannelTab[] = ['whatsapp'];
    if (instagramModule) list.push('instagram');
    if (messengerModule) list.push('facebook');
    list.push('web');
    if (telegramModule) list.push('telegram');
    return list;
  }, [instagramModule, messengerModule, telegramModule]);

  const [requested, setRequested] = useState<RequestedTab>({ tab: null, web: null, manual: false });
  const [tab, setTab] = useState<ChannelTab>('whatsapp');
  const [webTab, setWebTab] = useState<WebTab>('widget');

  useEffect(() => {
    // Read once on mount (no useSearchParams, so no Suspense boundary needed).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRequested(tabFromUrl());
  }, []);

  useEffect(() => {
    if (requested.tab && visible.includes(requested.tab)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTab(requested.tab);
      if (requested.web) setWebTab(requested.web);
    }
  }, [requested, visible]);

  const current = visible.includes(tab) ? tab : 'whatsapp';

  if (moduleGateLoading || !moduleReady || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      </div>
    );
  }

  // Channel setup is account-wide: owners and admins only.
  if (!canEditSettings) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-muted-foreground">
        <Lock className="h-5 w-5" />
        <p className="text-sm">{t('adminOnly')}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <PlugZap className="h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
      </div>

      <Tabs value={current} onValueChange={(v) => setTab(v as ChannelTab)}>
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="whatsapp" className="px-3">
            <MessageCircle />
            {t('tabs.whatsapp')}
          </TabsTrigger>
          {instagramModule && (
            <TabsTrigger value="instagram" className="px-3">
              {t('tabs.instagram')}
            </TabsTrigger>
          )}
          {messengerModule && (
            <TabsTrigger value="facebook" className="px-3">
              {t('tabs.facebook')}
            </TabsTrigger>
          )}
          <TabsTrigger value="web" className="px-3">
            <Globe />
            {t('tabs.web')}
          </TabsTrigger>
          {telegramModule && (
            <TabsTrigger value="telegram" className="px-3">
              <Send />
              {t('tabs.telegram')}
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="whatsapp" className="mt-4 space-y-6">
          {embeddedSignupModule ? (
            <>
              <section className="max-w-2xl">
                <WhatsAppEmbeddedSignup />
              </section>
              <details open={requested.manual} className="max-w-3xl rounded-lg border border-border p-4">
                <summary className="cursor-pointer text-sm font-medium text-foreground">
                  {t('whatsappManual')}
                </summary>
                <p className="mt-2 text-sm text-muted-foreground">{t('whatsappManualDesc')}</p>
                <div className="mt-4">
                  <WhatsAppConfig />
                </div>
              </details>
            </>
          ) : (
            <WhatsAppConfig />
          )}
        </TabsContent>

        {instagramModule && (
          <TabsContent value="instagram" className="mt-4">
            <InstagramSettings />
          </TabsContent>
        )}

        {messengerModule && (
          <TabsContent value="facebook" className="mt-4">
            <MessengerSettings />
          </TabsContent>
        )}

        <TabsContent value="web" className="mt-4">
          <Tabs value={webTab} onValueChange={(v) => setWebTab(v as WebTab)}>
            <TabsList variant="line">
              <TabsTrigger value="widget" className="px-3">
                {t('tabs.widget')}
              </TabsTrigger>
              <TabsTrigger value="form" className="px-3">
                {t('tabs.form')}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="widget" className="mt-4">
              <WidgetSettings />
            </TabsContent>
            <TabsContent value="form" className="mt-4">
              <LeadFormSettings />
            </TabsContent>
          </Tabs>
        </TabsContent>

        {telegramModule && (
          <TabsContent value="telegram" className="mt-4">
            <TelegramSettings />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
