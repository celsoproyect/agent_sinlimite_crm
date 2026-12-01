'use client';

// ============================================================
// Onboarding → Agente de IA. The account's agent already runs on its
// business type's template (module `agent_templates`, applied when the
// account was created); this form fills the template's variables, grouped
// in sections, with a live preview of the resulting instructions. The
// server renders the same template (/api/onboarding step 'agent').
// ============================================================

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight, Check, Loader2, TriangleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { BusinessType } from '@/lib/accounts/business-types';
import {
  DEFAULT_TEMPLATE_ANSWERS,
  renderAgentPrompt,
  TEMPLATE_FIELD_GROUPS,
  templateFields,
  type TemplateAnswers,
  type TemplateField,
} from '@/lib/onboarding/agent-templates';

export interface OnboardingAgentStepProps {
  businessName: string;
  businessType: BusinessType | null;
  /** The owner's last answers (migration 092), else the defaults. */
  initialAnswers?: TemplateAnswers;
  /** The agent has a prompt (template or hand-written). */
  configured: boolean;
  /** The prompt was written by hand: saving replaces it. */
  customized: boolean;
  busy: boolean;
  onSave: (answers: TemplateAnswers, autoReply: boolean) => Promise<void>;
}

/** Fields the owner has filled, out of the ones they type (selects don't count). Pure. */
export function answeredCount(fields: TemplateField[], answers: TemplateAnswers): { done: number; total: number } {
  const typed = fields.filter((f) => f.kind !== 'select');
  return { done: typed.filter((f) => !!answers[f.key]?.trim()).length, total: typed.length };
}

export function OnboardingAgentStep({
  businessName,
  businessType,
  initialAnswers,
  configured,
  customized,
  busy,
  onSave,
}: OnboardingAgentStepProps) {
  const t = useTranslations('Onboarding.agent');
  const tType = useTranslations('BusinessTypes');
  const type = businessType ?? 'general';
  const fields = useMemo(() => templateFields(type), [type]);
  const [answers, setAnswers] = useState<TemplateAnswers>(() => ({
    ...DEFAULT_TEMPLATE_ANSWERS,
    ...(initialAnswers ?? {}),
  }));
  const [autoReply, setAutoReply] = useState(true);

  const set = (key: string, value: string) => setAnswers((a) => ({ ...a, [key]: value }));
  const preview = useMemo(() => renderAgentPrompt(type, answers, businessName), [type, answers, businessName]);
  const progress = answeredCount(fields, answers);
  const canSave = !!answers.description?.trim();

  const placeholder = (field: TemplateField) =>
    field.key === 'description' || field.key === 'offerings'
      ? t(`phByType.${type}.${field.key}`)
      : t(`fields.${field.key}.ph`);

  const renderField = (field: TemplateField) => {
    const id = `ob-agent-${field.key}`;
    const label = (
      <Label htmlFor={field.kind === 'select' ? undefined : id} className="flex flex-wrap items-baseline gap-x-2">
        <span>{t(`fields.${field.key}.label`)}</span>
        {field.required && <span className="text-xs font-normal text-primary">{t('required')}</span>}
        {field.kind === 'list' && <span className="text-xs font-normal text-muted-foreground">{t('listHint')}</span>}
      </Label>
    );
    const value = answers[field.key] ?? '';

    let control;
    if (field.kind === 'select') {
      const namespace = field.key === 'tone' ? 'tones' : 'emojis';
      control = (
        <Select value={value} onValueChange={(v) => set(field.key, v ?? '')}>
          <SelectTrigger className="w-full" aria-label={t(`fields.${field.key}.label`)}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(field.options ?? []).map((opt) => (
              <SelectItem key={opt} value={opt}>
                {t(`${namespace}.${opt}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    } else if (field.kind === 'text') {
      control = (
        <Input
          id={id}
          maxLength={field.max}
          placeholder={placeholder(field)}
          value={value}
          onChange={(e) => set(field.key, e.target.value)}
        />
      );
    } else {
      const rows = field.key === 'offerings' || field.key === 'faqs' ? 5 : field.kind === 'list' ? 3 : 2;
      control = (
        <Textarea
          id={id}
          rows={field.key === 'description' ? 3 : rows}
          maxLength={field.max}
          placeholder={placeholder(field)}
          value={value}
          required={field.required}
          aria-required={field.required || undefined}
          onChange={(e) => set(field.key, e.target.value)}
        />
      );
    }

    const hint =
      field.key === 'agent_name' ? t('agentNameHint') : field.key === 'opening_hours' && type !== 'general' && type !== 'store' ? t('hoursHint') : null;
    const wide = field.kind !== 'text' && field.kind !== 'select';
    return (
      <div key={field.key} className={wide ? 'space-y-1.5 sm:col-span-2' : 'space-y-1.5'} data-field={field.key}>
        {label}
        {control}
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    );
  };

  return (
    <div data-step="agent">
      <div className="mb-5">
        <h2 className="text-lg font-semibold text-foreground">{t('title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('body', { type: tType(type) })}</p>
      </div>

      {customized ? (
        <p className="mb-4 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-foreground">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" /> {t('customized')}
        </p>
      ) : (
        configured && (
          <p className="mb-4 flex items-start gap-2 rounded-md border border-primary/30 bg-primary/10 px-3 py-2 text-sm text-foreground">
            <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" /> {t('already')}
          </p>
        )
      )}

      <p className="mb-4 text-xs text-muted-foreground" aria-live="polite">
        {t('progress', progress)}
      </p>

      <div className="space-y-6">
        {TEMPLATE_FIELD_GROUPS.map((group) => {
          const inGroup = fields.filter((f) => f.group === group);
          if (inGroup.length === 0) return null;
          return (
            <fieldset key={group} className="space-y-3" data-group={group}>
              <legend className="mb-3 text-sm font-semibold text-foreground">{t(`groups.${group}`)}</legend>
              <div className="grid gap-4 sm:grid-cols-2">{inGroup.map(renderField)}</div>
            </fieldset>
          );
        })}

        <details className="rounded-lg border border-border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-foreground">{t('preview')}</summary>
          <div className="space-y-2 border-t border-border p-3">
            <p className="text-xs text-muted-foreground">{t('previewHint')}</p>
            <pre
              data-preview="prompt"
              className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-xs break-words whitespace-pre-wrap text-foreground"
            >
              {preview}
            </pre>
          </div>
        </details>

        <label className="flex items-start gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={autoReply}
            onChange={(e) => setAutoReply(e.target.checked)}
            className="mt-0.5 size-4 accent-[var(--primary)]"
          />
          <span>{t('autoReply')}</span>
        </label>
        <p className="text-xs text-muted-foreground">{t('editLater')}</p>
      </div>

      <div className="mt-6 flex justify-end">
        <Button disabled={busy || !canSave} onClick={() => void onSave(answers, autoReply)} data-action="save-agent">
          {busy && <Loader2 className="size-4 animate-spin" />} {t('save')} <ArrowRight className="size-4" />
        </Button>
      </div>
    </div>
  );
}
