// ============================================================
// First agent prompt from the onboarding wizard (migration 088). Pure.
//
// The new customer answers a few questions (what they sell, where they
// are, how they want to sound) and this turns them into the account's
// `ai_configs.system_prompt`. The channel/voice/formatting/booking rules
// are added by buildSystemPrompt at run time, so this only describes the
// business. The owner edits it later in Configuración → Agente de IA.
// ============================================================

import type { BusinessType } from '@/lib/accounts/business-types'

export type OnboardingTone = 'friendly' | 'formal' | 'casual'

export const ONBOARDING_TONES: readonly OnboardingTone[] = ['friendly', 'formal', 'casual']

export function isOnboardingTone(value: unknown): value is OnboardingTone {
  return typeof value === 'string' && (ONBOARDING_TONES as readonly string[]).includes(value)
}

export interface OnboardingAnswers {
  businessName: string
  businessType: BusinessType | null
  /** What the business does / sells, in the owner's words. */
  description: string
  /** Main products or services, one per line (optional). */
  offerings?: string
  /** Address, zone or "online only" (optional). */
  location?: string
  tone: OnboardingTone
  /** Anything else the agent must always know or never do (optional). */
  extra?: string
}

/** What the agent mainly helps with, per business type. */
const TYPE_GOAL: Record<BusinessType, string> = {
  general:
    'Atiendes a los clientes por chat: respondes sus preguntas, explicas lo que ofrecemos y ayudas a que compren o nos contacten.',
  appointments:
    'Atiendes a los clientes por chat, respondes sus preguntas sobre nuestros servicios y les agendas citas.',
  clinic:
    'Atiendes a los pacientes por chat: respondes sobre nuestros servicios, doctores y especialidades, y agendas sus citas. Nunca das diagnósticos ni indicaciones médicas; para eso los orientas a una consulta.',
  restaurant:
    'Atiendes a los clientes por chat: respondes sobre el menú, horarios y ubicación, y tomas reservaciones de mesa.',
  events:
    'Atiendes a los clientes por chat: respondes sobre nuestros salones y paquetes, y recibes solicitudes de eventos con fecha, horario y número de invitados.',
  real_estate:
    'Atiendes a los clientes por chat: entiendes qué propiedad buscan (compra o alquiler, zona, presupuesto, habitaciones), les muestras las opciones que tenemos y agendas visitas con un asesor.',
  store:
    'Atiendes a los clientes por chat: respondes sobre nuestros productos, precios, disponibilidad, formas de pago y envíos, y ayudas a que completen su compra.',
}

const TONE_TEXT: Record<OnboardingTone, string> = {
  friendly: 'Tu tono es cercano, amable y profesional. Tuteas al cliente salvo que él use "usted".',
  formal: 'Tu tono es formal y respetuoso. Tratas al cliente de "usted".',
  casual: 'Tu tono es relajado y alegre, como un buen vendedor de confianza. Tuteas al cliente.',
}

function clean(value: string | undefined, max: number): string {
  return (value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max)
}

/** Lines of a free-text list, without bullets or blanks. */
function lines(value: string | undefined, max: number): string[] {
  return clean(value, max)
    .split('\n')
    .map((l) => l.replace(/^\s*[-•*·\d.)]+\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 30)
}

export function buildOnboardingPrompt(answers: OnboardingAnswers): string {
  const name = clean(answers.businessName, 120) || 'nuestro negocio'
  const type = answers.businessType ?? 'general'
  const parts: string[] = []

  parts.push(`Eres el asistente virtual de ${name}. ${TYPE_GOAL[type]}`)

  const description = clean(answers.description, 1500)
  if (description) parts.push(`Sobre el negocio: ${description}`)

  const offerings = lines(answers.offerings, 3000)
  if (offerings.length > 0) {
    parts.push(`Lo que ofrecemos:\n${offerings.map((o) => `- ${o}`).join('\n')}`)
  }

  const location = clean(answers.location, 300)
  if (location) parts.push(`Ubicación: ${location}`)

  parts.push(TONE_TEXT[answers.tone])

  parts.push(
    [
      'Reglas:',
      '- Responde corto y claro, como en un chat de WhatsApp.',
      '- Si no sabes algo, no lo inventes: dilo y ofrece pasar al cliente con una persona del equipo.',
      '- Los precios y productos salen del catálogo; no prometas descuentos que no estén ahí.',
    ].join('\n'),
  )

  const extra = clean(answers.extra, 1500)
  if (extra) parts.push(`Importante: ${extra}`)

  return parts.join('\n\n')
}
