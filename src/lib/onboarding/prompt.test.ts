import { describe, it, expect } from 'vitest'

import { buildOnboardingPrompt, isOnboardingTone } from './prompt'

describe('buildOnboardingPrompt', () => {
  it('describes the business from the answers', () => {
    const prompt = buildOnboardingPrompt({
      businessName: 'Barbería Don José',
      businessType: 'appointments',
      description: 'Barbería en Santiago con 10 años.',
      offerings: '- Corte – RD$500\n\n• Barba – RD$300\n3. Cejas',
      location: 'Calle del Sol #5, Santiago',
      tone: 'formal',
      extra: 'No abrimos los domingos.',
    })
    expect(prompt).toContain('Eres el asistente virtual de Barbería Don José.')
    expect(prompt).toContain('agendas citas')
    expect(prompt).toContain('Sobre el negocio: Barbería en Santiago con 10 años.')
    expect(prompt).toContain('Lo que ofrecemos:\n- Corte – RD$500\n- Barba – RD$300\n- Cejas')
    expect(prompt).toContain('Ubicación: Calle del Sol #5, Santiago')
    expect(prompt).toContain('"usted"')
    expect(prompt).toContain('Importante: No abrimos los domingos.')
  })

  it('skips the optional parts and falls back on the name', () => {
    const prompt = buildOnboardingPrompt({
      businessName: '  ',
      businessType: null,
      description: 'Vendemos ropa.',
      tone: 'friendly',
    })
    expect(prompt).toContain('nuestro negocio')
    expect(prompt).not.toContain('Lo que ofrecemos')
    expect(prompt).not.toContain('Ubicación')
    expect(prompt).not.toContain('Importante')
    expect(prompt).toContain('Reglas:')
  })

  it('tells a clinic agent never to diagnose', () => {
    const prompt = buildOnboardingPrompt({ businessName: 'Clínica', businessType: 'clinic', description: 'x', tone: 'friendly' })
    expect(prompt).toContain('Nunca das diagnósticos')
  })

  it('caps the offerings list at 30 lines', () => {
    const offerings = Array.from({ length: 50 }, (_, i) => `Producto ${i + 1}`).join('\n')
    const prompt = buildOnboardingPrompt({ businessName: 'T', businessType: 'store', description: 'x', offerings, tone: 'casual' })
    expect(prompt).toContain('- Producto 30')
    expect(prompt).not.toContain('- Producto 31')
  })
})

describe('isOnboardingTone', () => {
  it('accepts only the known tones', () => {
    expect(isOnboardingTone('casual')).toBe(true)
    expect(isOnboardingTone('rude')).toBe(false)
    expect(isOnboardingTone(1)).toBe(false)
  })
})
