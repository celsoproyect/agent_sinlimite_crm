'use client';

// What each Meta permission lets the CRM do, in plain words (Canales →
// Instagram / Facebook Messenger). Meta's reviewers check that the app
// says why it asks for each one; the business owner reads the same text.

import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function PermissionsExplainer({ permissions }: { permissions: readonly string[] }) {
  const t = useTranslations('Channels.permissions');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <ShieldCheck className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-3">
          {permissions.map((p) => (
            <li key={p} className="space-y-0.5">
              <code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">{p}</code>
              <p className="text-sm text-muted-foreground">{t.has(`scopes.${p}`) ? t(`scopes.${p}`) : p}</p>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-muted-foreground">{t('footer')}</p>
      </CardContent>
    </Card>
  );
}
