'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { SettingsChip } from '@/components/settings/settings-chip';
import { MODULE_META } from './modules-panel';
import { formatMoney } from './plans-panel';
import { MODULE_KEYS, type ModuleKey } from '@/lib/modules';
import type { PlanAddon } from '@/lib/plans/types';

interface AddonRow extends PlanAddon {
  account_count: number;
}

/**
 * Super admin → Planes → Módulos adicionales (migration 090): the add-ons
 * sold on top of any plan ("Restaurante +$29/mes"). Each one switches on
 * its modules for the accounts that have it; the super admin gives it to
 * a client in Cuentas y consumo → Plan, and its price adds to that
 * client's monthly bill. The website lists the active ones shown there.
 */
export function AddonsPanel() {
  const t = useTranslations('SuperAdmin.addons');
  const tSidebar = useTranslations('Sidebar');
  const locale = useLocale();
  const [loading, setLoading] = useState(true);
  const [migrated, setMigrated] = useState(true);
  const [addons, setAddons] = useState<AddonRow[]>([]);
  const [editing, setEditing] = useState<AddonRow | 'new' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/super-admin/addons', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setAddons(data.addons ?? []);
      setMigrated(data.migrated !== false);
    } catch {
      toast.error(t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          migrated ? (
            <Button variant="outline" onClick={() => setEditing('new')}>
              <Plus className="mr-1.5 h-4 w-4" /> {t('newAddon')}
            </Button>
          ) : null
        }
      />

      {!migrated ? (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {t('migrationPending')}
        </p>
      ) : loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> {t('loading')}
        </div>
      ) : addons.length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">{t('empty')}</Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {addons.map((a) => (
            <Card key={a.id} className="gap-3 p-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-foreground">{a.name}</h3>
                  <p className="text-sm text-foreground">
                    {t('pricePerMonth', { price: formatMoney(a.price, a.currency, locale) })}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {a.is_sector && <SettingsChip>{t('sectorChip')}</SettingsChip>}
                  {!a.is_active && <SettingsChip variant="muted">{t('inactive')}</SettingsChip>}
                  {a.is_active && !a.show_on_website && (
                    <SettingsChip variant="muted">{t('hiddenOnWebsite')}</SettingsChip>
                  )}
                </div>
              </div>
              {a.description ? <p className="text-sm text-muted-foreground">{a.description}</p> : null}
              <p className="text-xs text-muted-foreground">
                {a.modules.map((k) => tSidebar(MODULE_META[k].labelKey)).join(', ')}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {t('accountsCount', { count: a.account_count })}
                </span>
                <Button variant="outline" size="sm" onClick={() => setEditing(a)}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" /> {t('edit')}
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <AddonDialog
        addon={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void load();
        }}
      />
    </div>
  );
}

interface AddonDraft {
  name: string;
  description: string;
  price: string;
  currency: string;
  modules: ModuleKey[];
  is_sector: boolean;
  is_active: boolean;
  show_on_website: boolean;
  sort_order: string;
}

function draftFrom(addon: AddonRow | null): AddonDraft {
  return {
    name: addon?.name ?? '',
    description: addon?.description ?? '',
    price: addon ? String(addon.price) : '',
    currency: addon?.currency ?? 'USD',
    modules: addon?.modules ?? [],
    is_sector: addon?.is_sector ?? false,
    is_active: addon?.is_active ?? true,
    show_on_website: addon?.show_on_website ?? true,
    sort_order: addon ? String(addon.sort_order) : '0',
  };
}

function AddonDialog({
  addon,
  onClose,
  onSaved,
}: {
  addon: AddonRow | 'new' | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('SuperAdmin.addons');
  const tSidebar = useTranslations('Sidebar');
  const existing = addon && addon !== 'new' ? addon : null;
  const [draft, setDraft] = useState<AddonDraft>(() => draftFrom(existing));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Reset the form each time the dialog opens on an add-on.
  const [openedFor, setOpenedFor] = useState<AddonRow | 'new' | null>(null);
  if (addon !== openedFor) {
    setOpenedFor(addon);
    if (addon) {
      setDraft(draftFrom(existing));
      setConfirmDelete(false);
    }
  }

  const set = <K extends keyof AddonDraft>(key: K, value: AddonDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const toggleModule = (key: ModuleKey, on: boolean) =>
    setDraft((d) => ({
      ...d,
      modules: on ? [...d.modules.filter((k) => k !== key), key] : d.modules.filter((k) => k !== key),
    }));

  const save = async () => {
    if (!draft.name.trim()) {
      toast.error(t('nameRequired'));
      return;
    }
    if (draft.modules.length === 0) {
      toast.error(t('modulesRequired'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(
        existing ? `/api/super-admin/addons/${existing.id}` : '/api/super-admin/addons',
        {
          method: existing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...draft,
            price: draft.price === '' ? 0 : Number(draft.price),
            sort_order: Number(draft.sort_order) || 0,
          }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      toast.success(t('saved'));
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!existing) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/super-admin/addons/${existing.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.code === 'addon_in_use') {
        toast.error(t('inUse', { count: data.count ?? 0 }));
        return;
      }
      if (!res.ok) throw new Error();
      toast.success(t('deleted'));
      onSaved();
    } catch {
      toast.error(t('deleteFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={addon !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{existing ? t('editTitle') : t('newTitle')}</DialogTitle>
          <DialogDescription>{t('dialogDesc')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="addon-name">{t('name')}</Label>
              <Input
                id="addon-name"
                value={draft.name}
                maxLength={80}
                onChange={(e) => set('name', e.target.value)}
                placeholder={t('namePlaceholder')}
              />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="addon-desc">{t('descriptionLabel')}</Label>
              <Textarea
                id="addon-desc"
                rows={2}
                maxLength={500}
                value={draft.description}
                onChange={(e) => set('description', e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('descriptionHint')}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="addon-price">{t('price')}</Label>
              <Input
                id="addon-price"
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={draft.price}
                onChange={(e) => set('price', e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('priceHint')}</p>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="addon-currency">{t('currency')}</Label>
                <Input
                  id="addon-currency"
                  maxLength={3}
                  value={draft.currency}
                  onChange={(e) => set('currency', e.target.value.toUpperCase())}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="addon-order">{t('sortOrder')}</Label>
                <Input
                  id="addon-order"
                  type="number"
                  step={1}
                  value={draft.sort_order}
                  onChange={(e) => set('sort_order', e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-foreground">{t('modulesTitle')}</h4>
            <p className="text-xs text-muted-foreground">{t('modulesHint')}</p>
            <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
              {MODULE_KEYS.map((key) => {
                const meta = MODULE_META[key];
                const Icon = meta.icon;
                return (
                  <label
                    key={key}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-2 py-1.5 hover:bg-muted"
                  >
                    <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
                      <Icon className="size-4 shrink-0 text-muted-foreground" />
                      {tSidebar(meta.labelKey)}
                    </span>
                    <Switch
                      checked={draft.modules.includes(key)}
                      onCheckedChange={(v) => toggleModule(key, !!v)}
                    />
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ['is_sector', 'isSector'],
                ['is_active', 'active'],
                ['show_on_website', 'showOnWebsite'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border px-3 py-2"
              >
                <span className="min-w-0 text-sm text-foreground">{t(label)}</span>
                <Switch checked={draft[key]} onCheckedChange={(v) => set(key, !!v)} />
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t('isSectorHint')}</p>
        </div>

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          {existing ? (
            confirmDelete ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">{t('deleteConfirm')}</span>
                <Button variant="destructive" size="sm" onClick={remove} disabled={saving}>
                  {t('deleteYes')}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                  {t('cancel')}
                </Button>
              </div>
            ) : (
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={saving}>
                <Trash2 className="mr-1.5 h-4 w-4" /> {t('delete')}
              </Button>
            )
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>
              {t('cancel')}
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              {t('save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
