import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'

import es from '../../../messages/es.json'
import en from '../../../messages/en.json'
import { FAILURE_KINDS, CANCEL_HINTS } from '@/lib/whatsapp/signup-ui'

import { WhatsAppConnectHeader, WhatsAppConnectView, type WhatsAppConnectViewProps } from './whatsapp-connect'

const noop = () => undefined

const base: WhatsAppConnectViewProps = {
  configured: true,
  coexistenceEnabled: false,
  option: 'new',
  pin: '',
  pinError: false,
  phase: 'idle',
  processingStep: 0,
  failure: null,
  cancelHint: null,
  connected: null,
  onChooseOption: noop,
  onPinChange: noop,
  onConnect: noop,
  onRetry: noop,
}

function render(props: Partial<WhatsAppConnectViewProps> = {}, messages: Record<string, unknown> = es) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="es" messages={messages} timeZone="America/Santo_Domingo">
      <WhatsAppConnectView {...base} {...props} />
    </NextIntlClientProvider>,
  )
}

// Rendered markup escapes quotes; compare against plain text.
const text = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const wa = es.WhatsAppConnect

describe('WhatsAppConnectView: initial state', () => {
  it('flag off: Coexistence card disabled with "Próximamente", "nuevo" selected', () => {
    const html = text(render({ coexistenceEnabled: false, option: 'new' }))
    expect(html).toContain('role="radiogroup"')
    expect(html).toMatch(/aria-checked="false" aria-disabled="true"[^>]*data-option="coexistence"/)
    expect(html).toMatch(/aria-checked="true"[^>]*data-option="new"/)
    expect(html).toContain(wa.comingSoon)
    expect(html).toContain(wa.comingSoonNote)
    expect(html).not.toContain(wa.recommended)
    // New number: PIN and the "access to the number" line.
    expect(html).toContain(wa.pinLabel)
    expect(html).toContain(wa.before.number)
  })

  it('flag on: Coexistence preselected with "Recomendado"', () => {
    const html = text(render({ coexistenceEnabled: true, option: 'coexistence' }))
    expect(html).toMatch(/aria-checked="true"[^>]*data-option="coexistence"/)
    expect(html).not.toMatch(/aria-disabled="true"[^>]*data-option="coexistence"/)
    expect(html).toContain(wa.recommended)
    expect(html).not.toContain(wa.comingSoon)
    expect(html).not.toContain(wa.pinLabel)
    expect(html).not.toContain(wa.before.number)
    expect(html).toContain(wa.coexistenceNote)
  })

  it('shows the checklist, the button and the secure note', () => {
    const html = text(render())
    expect(html).toContain(wa.chooseLegend)
    expect(html).toContain(wa.before.title)
    expect(html).toContain(wa.before.facebook)
    expect(html).toContain(wa.before.payment)
    expect(html).toContain(wa.connect)
    expect(html).toContain('data-glyph="whatsapp"')
    expect(html).toContain(wa.secureNote)
  })

  it('only the selected card is in the tab order', () => {
    const html = render({ coexistenceEnabled: true, option: 'new' })
    expect(html).toMatch(/tabindex="-1"[^>]*data-option="coexistence"/)
    expect(html).toMatch(/tabindex="0"[^>]*data-option="new"/)
  })

  it('PIN is hidden, numeric, max 6, with a show/hide button', () => {
    const html = text(render({ pin: '123456' }))
    const input = html.match(/<input[^>]*data-field="pin"[^>]*>/)?.[0] ?? ''
    expect(input).toContain('type="password"')
    expect(input).toContain('inputMode="numeric"')
    expect(input).toContain('maxLength="6"')
    expect(input).toContain('pattern="[0-9]*"')
    expect(input).toContain('autoComplete="off"')
    const toggle = html.match(/<button[^>]*data-action="toggle-pin"[^>]*>/)?.[0] ?? ''
    expect(toggle).toContain('type="button"')
    expect(toggle).toContain(`aria-label="${wa.pinShow}"`)
    expect(toggle).toContain('aria-pressed="false"')
    expect(toggle).toMatch(/aria-controls="[^"]+"/)
    expect(wa.pinShow).toBe('Mostrar PIN')
    expect(wa.pinHide).toBe('Ocultar PIN')
  })

  it('no PIN field for "Ya uso WhatsApp Business"', () => {
    const html = render({ coexistenceEnabled: true, option: 'coexistence' })
    expect(html).not.toContain('data-field="pin"')
    expect(html).not.toContain('data-action="toggle-pin"')
  })

  it('PIN error is announced on the field', () => {
    const html = text(render({ pinError: true }))
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain(wa.pinInvalid)
  })

  it('platform without config disables the button', () => {
    const html = text(render({ configured: false }))
    expect(html).toContain(wa.notConfigured)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-action="connect"/)
  })
})

describe('WhatsAppConnectView: states', () => {
  it('opening: spinner, "Abriendo Meta…", button disabled', () => {
    const html = text(render({ phase: 'opening' }))
    expect(html).toContain(wa.opening)
    expect(html).toContain('animate-spin')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-action="connect"/)
  })

  it('processing: the checklist box becomes ticking steps', () => {
    const html = text(render({ phase: 'processing', processingStep: 1 }))
    expect(html).toContain('data-box="processing"')
    expect(html).not.toContain('data-box="before"')
    expect(html).toContain('data-step="verifying" data-status="done"')
    expect(html).toContain('data-step="connecting" data-status="active"')
    expect(html).toContain('data-step="activating" data-status="pending"')
    expect(html).toContain(wa.processing.verifying)
    expect(html).toContain(wa.processing.activating)
  })

  it('cancelled: neutral note plus the hint for Meta step', () => {
    const html = text(render({ phase: 'cancelled', cancelHint: 'verification' }))
    expect(html).toContain('data-note="cancelled"')
    expect(html).toContain(wa.cancelled)
    expect(html).toContain(wa.cancelHints.verification)
    expect(html).not.toContain('role="alert"')
  })

  it('popup blocked', () => {
    const html = text(render({ phase: 'error', failure: 'popup_blocked' }))
    expect(html).toContain(wa.errors.popup_blocked)
    expect(html).toContain(wa.retry)
  })

  it('already on WhatsApp: points to the Coexistence card only when it exists', () => {
    expect(text(render({ phase: 'error', failure: 'already_on_whatsapp', coexistenceEnabled: true }))).toContain(
      wa.errors.already_on_whatsapp,
    )
    expect(text(render({ phase: 'error', failure: 'already_on_whatsapp', coexistenceEnabled: false }))).toContain(
      wa.errors.already_on_whatsapp_soon,
    )
  })

  it('Meta gave a code without FINISH: its own message with "Reintentar", not the generic one', () => {
    const html = text(render({ phase: 'error', failure: 'meta_incomplete' }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('data-error="meta_incomplete"')
    expect(html).toContain(
      "Meta no completó la conexión de WhatsApp. Si te aparece 'Continuar con tu configuración anterior', elige 'Editar configuración' y completa todos los pasos.",
    )
    expect(html).not.toContain(wa.errors.generic)
    expect(html).toContain(wa.retry)
  })

  it('Meta code 200 and the generic error, each with "Reintentar"', () => {
    const perm = text(render({ phase: 'error', failure: 'meta_permissions' }))
    expect(perm).toContain(wa.errors.meta_permissions)
    const generic = text(render({ phase: 'error', failure: 'generic' }))
    expect(generic).toContain('role="alert"')
    expect(generic).toContain(wa.errors.generic)
    expect(generic).toContain(wa.retry)
  })

  it('connected: green card with the formatted number, name, "¡Listo!" and the payment notice', () => {
    const html = text(
      render({ connected: { displayPhoneNumber: '+1 829-805-9191', verifiedName: 'Agentes Sin Límite' } }),
    )
    expect(html).toContain('data-state="connected"')
    expect(html).toContain('+1 829 805 9191')
    expect(html).toContain('Agentes Sin Límite')
    expect(html).toContain(wa.connected.ready)
    expect(html).toContain(wa.payment.manager)
    expect(html).toContain('https://business.facebook.com/wa/manage/home/')
    expect(html).not.toContain('role="radiogroup"')
  })

  it('connected without a number still says connected', () => {
    const html = text(render({ connected: { displayPhoneNumber: null, verifiedName: null } }))
    expect(html).toContain(wa.connected.noNumber)
  })

  it('renders in English too', () => {
    const html = text(render({}, en))
    expect(html).toContain(en.WhatsAppConnect.connect)
    expect(html).toContain(en.WhatsAppConnect.options.new.title)
  })
})

describe('WhatsAppConnectHeader', () => {
  it('glyph at 32px beside the title, decorative', () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="es" messages={es} timeZone="America/Santo_Domingo">
        <WhatsAppConnectHeader />
      </NextIntlClientProvider>,
    )
    expect(html).toContain('src="/brand/whatsapp-glyph.svg"')
    expect(html).toContain('width="32"')
    expect(html).toContain('alt=""')
    expect(text(html)).toContain(wa.title)
    expect(text(html)).toContain(wa.subtitle)
  })
})

describe('messages', () => {
  const keys = (obj: unknown, prefix = ''): string[] =>
    obj && typeof obj === 'object'
      ? Object.entries(obj).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
      : [prefix]

  it('es and en have the same WhatsAppConnect and Onboarding.whatsapp keys', () => {
    expect(keys(en.WhatsAppConnect).sort()).toEqual(keys(es.WhatsAppConnect).sort())
    expect(keys(en.Onboarding.whatsapp).sort()).toEqual(keys(es.Onboarding.whatsapp).sort())
  })

  it('every failure kind and cancel hint has a text', () => {
    for (const kind of FAILURE_KINDS) expect(es.WhatsAppConnect.errors[kind]).toBeTruthy()
    for (const hint of CANCEL_HINTS) expect(es.WhatsAppConnect.cancelHints[hint]).toBeTruthy()
  })
})

describe('one flow in both places', () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8')

  it('Canales and onboarding both render the shared component', () => {
    const channels = read('src/components/channels/whatsapp-embedded-signup.tsx')
    const onboarding = read('src/components/onboarding/whatsapp-step.tsx')
    for (const src of [channels, onboarding]) {
      expect(src).toContain("from '@/components/whatsapp/whatsapp-connect'")
      expect(src).toContain('useWhatsAppConnect(')
      expect(src).not.toContain('FB.login')
      expect(src).not.toContain('loadFacebookSdk')
    }
    expect(channels).toContain("useWhatsAppConnect('channels')")
    expect(onboarding).toContain("useWhatsAppConnect('onboarding')")
  })
})
