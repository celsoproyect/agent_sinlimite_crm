import { describe, expect, it } from 'vitest'

import { BUSINESS_TYPES } from '@/lib/accounts/business-types'

import {
  agentTemplate,
  isUntouchedTemplatePrompt,
  parseStoredTemplate,
  parseTemplateAnswers,
  renderAgentPrompt,
  renderTemplate,
  TEMPLATE_FIELDS,
  templateFields,
} from './agent-templates'

const FULL: Record<string, string> = Object.fromEntries(
  TEMPLATE_FIELDS.filter((f) => f.kind !== 'select').map((f) => [f.key, `valor de ${f.key}`]),
)

describe('renderTemplate', () => {
  it('fills values and drops empty sections', () => {
    const tpl = '# A\n{{#x}}X: {{x}}{{/x}}\n{{^y}}sin y{{/y}}\n# B\n{{#z}}{{z}}{{/z}}'
    expect(renderTemplate(tpl, { x: 'uno', y: '', z: '' })).toBe('# A\nX: uno\nsin y')
  })

  it('never leaves placeholders, even for unknown keys', () => {
    expect(renderTemplate('Hola {{nadie}} {{#otro}}x{{/otro}}', {})).toBe('Hola')
  })
})

describe('renderAgentPrompt', () => {
  for (const type of BUSINESS_TYPES) {
    it(`${type}: bare template is complete and clean`, () => {
      const prompt = renderAgentPrompt(type, {}, 'Mi Negocio')
      expect(prompt).not.toMatch(/\{\{|\}\}/)
      expect(prompt).toContain('Eres el asistente virtual de Mi Negocio.')
      expect(prompt).toContain('# Cómo atiendes')
      expect(prompt).toContain('# Reglas')
      expect(prompt).not.toMatch(/\n{3,}/)
      // Headings with nothing under them are gone.
      expect(prompt).not.toContain('# Políticas')
      expect(prompt).not.toContain('# Preguntas frecuentes')
    })

    it(`${type}: every field it asks for shows up when filled`, () => {
      const prompt = renderAgentPrompt(type, FULL, 'Mi Negocio')
      expect(prompt).not.toMatch(/\{\{|\}\}/)
      for (const field of templateFields(type)) {
        if (field.kind === 'select') continue
        expect(prompt, field.key).toContain(`valor de ${field.key}`)
      }
      expect(prompt).toContain('Eres valor de agent_name, asistente virtual de Mi Negocio.')
    })
  }

  it('fields of another type are ignored', () => {
    const prompt = renderAgentPrompt('store', { description: 'x', insurances: 'ARS Humano' }, 'T')
    expect(prompt).not.toContain('ARS Humano')
  })

  it('list fields become bullets without the owner markers', () => {
    const prompt = renderAgentPrompt(
      'appointments',
      { description: 'x', offerings: '1. Corte – RD$500\n• Barba – RD$300\n\n- Cejas' },
      'B',
    )
    expect(prompt).toContain('- Corte – RD$500\n- Barba – RD$300\n- Cejas')
  })

  it('tone and emojis change the style lines', () => {
    expect(renderAgentPrompt('general', { tone: 'formal', emojis: 'none' }, 'N')).toMatch(/usted[\s\S]*No uses emojis/)
    expect(renderAgentPrompt('general', { tone: 'nope' }, 'N')).toContain('Tuteas al cliente')
  })

  it('clinic carries the emergency and no-diagnosis rules', () => {
    const prompt = renderAgentPrompt('clinic', {}, 'Clínica')
    expect(prompt).toContain('911')
    expect(prompt).toContain('Nunca des diagnósticos')
  })

  it('an owner value cannot inject template syntax', () => {
    const prompt = renderAgentPrompt('general', { description: 'Hola {{business_name}} {{#x}}' }, 'N')
    expect(prompt).toContain('Hola business_name #x')
  })

  it('a blank business name still reads well', () => {
    expect(renderAgentPrompt('general', {}, '  ')).toContain('asistente virtual de nuestro negocio')
  })

  it('every type has its own template text', () => {
    const texts = new Set(BUSINESS_TYPES.map((t) => agentTemplate(t)))
    expect(texts.size).toBe(BUSINESS_TYPES.length)
  })
})

describe('parseTemplateAnswers', () => {
  it('keeps known fields, clamps them and defaults the selects', () => {
    const out = parseTemplateAnswers('general', {
      description: '  x  ',
      agent_name: 'a'.repeat(100),
      unknown: 'y',
      emojis: 'many',
    })
    expect(out.description).toBe('x')
    expect(out.agent_name).toHaveLength(40)
    expect(out.unknown).toBeUndefined()
    expect(out.tone).toBe('friendly')
    expect(out.emojis).toBe('few')
  })

  it('tolerates junk', () => {
    expect(parseTemplateAnswers('store', null)).toEqual({ tone: 'friendly', emojis: 'few' })
    expect(parseTemplateAnswers('store', { description: 5 }).description).toBeUndefined()
  })
})

describe('isUntouchedTemplatePrompt', () => {
  it('empty prompt or an exact template render is untouched', () => {
    expect(isUntouchedTemplatePrompt('', [])).toBe(true)
    expect(isUntouchedTemplatePrompt(null, [])).toBe(true)
    const prompt = renderAgentPrompt('clinic', {}, 'Clínica Sol')
    expect(isUntouchedTemplatePrompt(prompt, [{ type: 'clinic', businessName: 'Clínica Sol' }])).toBe(true)
    const answered = renderAgentPrompt('clinic', { description: 'x' }, 'Clínica Sol')
    expect(
      isUntouchedTemplatePrompt(answered, [{ type: 'clinic', businessName: 'Clínica Sol', answers: { description: 'x' } }]),
    ).toBe(true)
  })

  it('an edited prompt is customized', () => {
    const prompt = renderAgentPrompt('clinic', {}, 'Clínica Sol') + '\nNo atendemos domingos.'
    expect(isUntouchedTemplatePrompt(prompt, [{ type: 'clinic', businessName: 'Clínica Sol' }])).toBe(false)
    expect(isUntouchedTemplatePrompt('Eres el bot de mi tienda', [{ type: 'store', businessName: 'X' }])).toBe(false)
  })
})

describe('parseStoredTemplate', () => {
  it('reads a stored row and rejects junk', () => {
    expect(parseStoredTemplate({ type: 'store', version: 1, business_name: 'T', answers: { description: 'x' } })).toEqual({
      type: 'store',
      version: 1,
      business_name: 'T',
      answers: { description: 'x', tone: 'friendly', emojis: 'few' },
    })
    expect(parseStoredTemplate({ type: 'nope' })).toBeNull()
    expect(parseStoredTemplate(null)).toBeNull()
  })
})
