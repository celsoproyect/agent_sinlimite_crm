import crypto from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (v: string) => `decrypted:${v}`,
}))

import {
  directConnection,
  isDirectNumber,
  legacyWhatsAppAppEnabled,
  whatsappAccessToken,
  whatsappAppId,
  whatsappAppVerifyToken,
  whatsappWebhookSecrets,
} from './app-config'
import { verifyMetaWebhookSignatureAny } from './webhook-signature'

const sign = (body: string, secret: string) =>
  'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')

describe('WHATSAPP_USE_LEGACY_APP', () => {
  it('defaults to true and accepts the usual false spellings', () => {
    expect(legacyWhatsAppAppEnabled({})).toBe(true)
    expect(legacyWhatsAppAppEnabled({ WHATSAPP_USE_LEGACY_APP: 'true' })).toBe(true)
    for (const v of ['false', 'FALSE', '0', 'off', 'no']) {
      expect(legacyWhatsAppAppEnabled({ WHATSAPP_USE_LEGACY_APP: v })).toBe(false)
    }
  })

  it('uses the platform app id, the legacy one only as a fallback while the flag is on', () => {
    expect(whatsappAppId({ META_APP_ID: 'new', WHATSAPP_LEGACY_APP_ID: 'old' })).toBe('new')
    expect(whatsappAppId({ WHATSAPP_LEGACY_APP_ID: 'old' })).toBe('old')
    expect(whatsappAppId({ WHATSAPP_LEGACY_APP_ID: 'old', WHATSAPP_USE_LEGACY_APP: 'false' })).toBeUndefined()
  })
})

describe('webhook signature with both apps', () => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] })
  const env = { META_APP_SECRET: 'new-secret', WHATSAPP_LEGACY_APP_SECRET: 'old-secret' }

  it('accepts the new app and, during the transition, the old one', () => {
    const secrets = whatsappWebhookSecrets(env)
    expect(secrets).toEqual(['new-secret', 'old-secret'])
    expect(verifyMetaWebhookSignatureAny(body, sign(body, 'new-secret'), secrets)).toBe(true)
    expect(verifyMetaWebhookSignatureAny(body, sign(body, 'old-secret'), secrets)).toBe(true)
    expect(verifyMetaWebhookSignatureAny(body, sign(body, 'someone-else'), secrets)).toBe(false)
    expect(verifyMetaWebhookSignatureAny(body.replace('[]', '[1]'), sign(body, 'new-secret'), secrets)).toBe(false)
  })

  it('drops the old app when the flag is off', () => {
    const secrets = whatsappWebhookSecrets({ ...env, WHATSAPP_USE_LEGACY_APP: 'false' })
    expect(secrets).toEqual(['new-secret'])
    expect(verifyMetaWebhookSignatureAny(body, sign(body, 'old-secret'), secrets)).toBe(false)
  })

  it('fails closed with no secret at all', () => {
    expect(whatsappWebhookSecrets({})).toEqual([])
    expect(verifyMetaWebhookSignatureAny(body, sign(body, ''), [])).toBe(false)
  })

  it('never lists the same secret twice', () => {
    expect(whatsappWebhookSecrets({ META_APP_SECRET: 's', WHATSAPP_LEGACY_APP_SECRET: 's' })).toEqual(['s'])
  })
})

describe('app verify token', () => {
  it('prefers the WhatsApp one and falls back to the Messenger one', () => {
    expect(whatsappAppVerifyToken({ WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'wa', META_WEBHOOK_VERIFY_TOKEN: 'm' })).toBe('wa')
    expect(whatsappAppVerifyToken({ META_WEBHOOK_VERIFY_TOKEN: 'm' })).toBe('m')
    expect(whatsappAppVerifyToken({})).toBeUndefined()
  })
})

describe('direct mode', () => {
  const env = {
    WHATSAPP_DIRECT_SYSTEM_TOKEN: 'system-token',
    WHATSAPP_DIRECT_PHONE_NUMBER_ID: 'own-number',
    WHATSAPP_DIRECT_WABA_ID: 'own-waba',
  }

  it('needs both the token and the number', () => {
    expect(directConnection({})).toBeNull()
    expect(directConnection({ WHATSAPP_DIRECT_SYSTEM_TOKEN: 't' })).toBeNull()
    expect(directConnection({ WHATSAPP_DIRECT_PHONE_NUMBER_ID: 'p' })).toBeNull()
    expect(directConnection(env)).toEqual({ token: 'system-token', phoneNumberId: 'own-number', wabaId: 'own-waba' })
  })

  it('gives the system token only to the own number; every other account keeps its stored token', () => {
    expect(whatsappAccessToken({ access_token: 'enc-own', phone_number_id: 'own-number' }, env)).toBe('system-token')
    expect(whatsappAccessToken({ access_token: 'enc-client', phone_number_id: 'client-number' }, env)).toBe(
      'decrypted:enc-client',
    )
    expect(isDirectNumber('own-number', env)).toBe(true)
    expect(isDirectNumber('client-number', env)).toBe(false)
  })

  it('changes nothing when unset', () => {
    expect(whatsappAccessToken({ access_token: 'enc-own', phone_number_id: 'own-number' }, {})).toBe('decrypted:enc-own')
    expect(isDirectNumber('own-number', {})).toBe(false)
  })
})
