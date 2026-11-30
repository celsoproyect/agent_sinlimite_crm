import { beforeEach, describe, expect, it } from 'vitest'

import {
  __resetOpsConfirmationsForTests,
  beginOpsTurn,
  CONFIRMATION_TTL_MS,
  confirmationsAskedIn,
  looksLikeConfirmation,
  requestConfirmation,
  takeConfirmed,
} from './ops-confirmations'

const ACTION = { kind: 'cancel' as const, key: 'booking-1', summary: '¿Cancelo CITA-ABC123? Responde «sí» para confirmar.' }

beforeEach(() => __resetOpsConfirmationsForTests())

describe('looksLikeConfirmation', () => {
  it('accepts a plain yes in Spanish or English', () => {
    for (const t of ['sí', 'Si', 'dale', 'Sí, cancélala', 'ok', 'confírmalo por favor', 'cancélala', 'muévela ya', 'de acuerdo', 'yes', 'go ahead']) {
      expect(looksLikeConfirmation(t)).toBe(true)
    }
  })

  it('never reads a no, a doubt or a new request as a yes', () => {
    for (const t of ['no', 'No, espera', 'espera', 'mejor no', '¿qué tengo mañana?', 'cancela todas las citas de hoy y', '']) {
      expect(looksLikeConfirmation(t)).toBe(false)
    }
    expect(looksLikeConfirmation(`sí ${'x'.repeat(200)}`)).toBe(false)
  })
})

describe('takeConfirmed', () => {
  it('runs only in the next owner message, once', () => {
    const t1 = beginOpsTurn('acc', 'cancela la cita', 1_000)
    requestConfirmation(t1, ACTION)
    expect(confirmationsAskedIn(t1)).toEqual([ACTION.summary])
    expect(takeConfirmed(t1, 'cancel', 'booking-1')).toEqual({ ok: false, reason: 'same_turn' })

    const t2 = beginOpsTurn('acc', 'sí', 2_000)
    expect(confirmationsAskedIn(t2)).toEqual([])
    expect(takeConfirmed(t2, 'cancel', 'other')).toEqual({ ok: false, reason: 'none' })
    expect(takeConfirmed(t2, 'move', 'booking-1')).toEqual({ ok: false, reason: 'none' })
    expect(takeConfirmed(t2, 'cancel', 'booking-1')).toMatchObject({ ok: true, action: { key: 'booking-1' } })
    expect(takeConfirmed(t2, 'cancel', 'booking-1')).toEqual({ ok: false, reason: 'none' })
  })

  it('refuses when the owner did not say yes', () => {
    requestConfirmation(beginOpsTurn('acc', 'cancela', 1_000), ACTION)
    expect(takeConfirmed(beginOpsTurn('acc', 'no', 2_000), 'cancel', 'booking-1')).toEqual({ ok: false, reason: 'not_a_yes' })
  })

  it('expires after the TTL and after a skipped turn', () => {
    requestConfirmation(beginOpsTurn('acc', 'cancela', 0), ACTION)
    expect(takeConfirmed(beginOpsTurn('acc', 'sí', CONFIRMATION_TTL_MS + 1), 'cancel', 'booking-1').ok).toBe(false)

    requestConfirmation(beginOpsTurn('acc', 'cancela', 0), ACTION)
    beginOpsTurn('acc', '¿y mañana?', 1_000)
    expect(takeConfirmed(beginOpsTurn('acc', 'sí', 2_000), 'cancel', 'booking-1').ok).toBe(false)
  })

  it('keeps accounts apart and needs a turn', () => {
    requestConfirmation(beginOpsTurn('acc', 'cancela', 0), ACTION)
    expect(takeConfirmed(beginOpsTurn('other', 'sí', 1), 'cancel', 'booking-1').ok).toBe(false)
    expect(takeConfirmed(undefined, 'cancel', 'booking-1')).toEqual({ ok: false, reason: 'none' })
  })
})
