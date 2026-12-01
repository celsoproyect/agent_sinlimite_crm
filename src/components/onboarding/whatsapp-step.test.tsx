import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'

import es from '../../../messages/es.json'

import {
  MANUAL_CONNECTION_URL,
  nextAction,
  OnboardingWhatsAppStep,
  WhatsAppStepFrame,
} from './whatsapp-step'

const noop = () => undefined
const text = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const t = es.Onboarding.whatsapp

const wrap = (node: React.ReactNode) =>
  text(
    renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="America/Santo_Domingo">
        {node}
      </NextIntlClientProvider>,
    ),
  )

const frame = (connected: boolean) =>
  wrap(
    <WhatsAppStepFrame connected={connected} showManualLink={!connected} backDisabled={false} onBack={noop} onNext={noop}>
      <p>body</p>
    </WhatsAppStepFrame>,
  )

describe('"Siguiente" in the WhatsApp step', () => {
  it('asks "¿Continuar sin WhatsApp?" only when nothing is connected', () => {
    expect(nextAction(false)).toBe('confirm')
    expect(nextAction(true)).toBe('next')
  })

  it('is always enabled; outline until connected, then primary', () => {
    const off = frame(false)
    const on = frame(true)
    const nextButton = (html: string) => html.match(/<button[^>]*data-action="next"[^>]*>/)?.[0] ?? ''
    expect(nextButton(off)).not.toContain('disabled=""')
    expect(nextButton(on)).not.toContain('disabled=""')
    expect(nextButton(off)).toContain('border-border')
    expect(nextButton(on)).not.toContain('border-border')
    expect(nextButton(on)).toContain('bg-primary')
  })

  it('the dialog stays closed until "Siguiente" is pressed', () => {
    const html = frame(false)
    expect(html).not.toContain(t.skipTitle)
    expect(t.skipTitle).toBe('¿Continuar sin WhatsApp?')
    expect(t.skipBody).toBe('Podrás conectarlo después desde Canales.')
    expect(t.connectNow).toBe('Conectar ahora')
    expect(t.continueWithout).toBe('Continuar sin WhatsApp')
  })
})

describe('WhatsAppStepFrame', () => {
  it('not connected: header with glyph, manual link and the "later" text', () => {
    const html = frame(false)
    expect(html).toContain('src="/brand/whatsapp-glyph.svg"')
    expect(html).toContain(es.WhatsAppConnect.title)
    expect(html).toContain(`href="${MANUAL_CONNECTION_URL}"`)
    expect(html).toContain(t.manualLink)
    expect(html).toContain(t.later)
  })

  it('connected: no manual link and no "later" text', () => {
    const html = frame(true)
    expect(html).toContain('data-connected="true"')
    expect(html).not.toContain(t.manualLink)
    expect(html).not.toContain(t.later)
  })
})

describe('module whatsapp_embedded_signup on', () => {
  it('starts loading the connection status inside the same frame', () => {
    const html = wrap(
      <OnboardingWhatsAppStep
        embeddedSignup
        alreadyConnected={false}
        backDisabled
        onBack={noop}
        onNext={noop}
        onConnected={noop}
      />,
    )
    expect(html).toContain('data-step="whatsapp"')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain(t.manualLink)
    expect(html).not.toContain('data-variant="module-off"')
  })
})

describe('module whatsapp_embedded_signup off', () => {
  it('shows the simple version with "Abrir Canales"', () => {
    const html = wrap(
      <OnboardingWhatsAppStep
        embeddedSignup={false}
        alreadyConnected={false}
        backDisabled={false}
        onBack={noop}
        onNext={noop}
        onConnected={noop}
      />,
    )
    expect(html).toContain('data-variant="module-off"')
    expect(html).toContain(es.WhatsAppConnect.title)
    expect(html).toContain(t.moduleOff)
    expect(html).toContain(t.open)
    expect(html).toContain('href="/channels?tab=whatsapp"')
    expect(html).not.toContain('role="radiogroup"')
  })

  it('an account already connected (manual) sees the connected card', () => {
    const html = wrap(
      <OnboardingWhatsAppStep
        embeddedSignup={false}
        alreadyConnected
        backDisabled={false}
        onBack={noop}
        onNext={noop}
        onConnected={noop}
      />,
    )
    expect(html).toContain('data-state="connected"')
    expect(html).toContain(es.WhatsAppConnect.connected.ready)
  })
})
