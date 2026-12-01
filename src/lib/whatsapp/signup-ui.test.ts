import { describe, expect, it } from 'vitest'

import {
  cancelHint,
  classifyFailure,
  connectOptions,
  formatPhoneNumber,
  initialOption,
  isValidPin,
  looksLikePopupBlocked,
  nextOption,
  outcomeAfterCode,
  POPUP_BLOCKED_MS,
  sanitizePin,
} from './signup-ui'

describe('initialOption / connectOptions (WHATSAPP_COEXISTENCE_ENABLED)', () => {
  it('preselects "Ya uso WhatsApp Business" only when Coexistence is on', () => {
    expect(initialOption(true)).toBe('coexistence')
    expect(initialOption(false)).toBe('new')
  })

  it('disables the Coexistence card while the flag is off', () => {
    expect(connectOptions(false)).toEqual([
      { value: 'coexistence', disabled: true },
      { value: 'new', disabled: false },
    ])
    expect(connectOptions(true).every((o) => !o.disabled)).toBe(true)
  })
})

describe('nextOption (arrow keys in the radio group)', () => {
  const both = connectOptions(true)
  const onlyNew = connectOptions(false)

  it('moves and wraps with the arrows', () => {
    expect(nextOption(both, 'coexistence', 'ArrowRight')).toBe('new')
    expect(nextOption(both, 'coexistence', 'ArrowDown')).toBe('new')
    expect(nextOption(both, 'new', 'ArrowRight')).toBe('coexistence')
    expect(nextOption(both, 'new', 'ArrowUp')).toBe('coexistence')
    expect(nextOption(both, 'coexistence', 'ArrowLeft')).toBe('new')
  })

  it('handles Home/End and ignores other keys', () => {
    expect(nextOption(both, 'new', 'Home')).toBe('coexistence')
    expect(nextOption(both, 'coexistence', 'End')).toBe('new')
    expect(nextOption(both, 'new', 'a')).toBeNull()
    expect(nextOption(both, 'new', 'Tab')).toBeNull()
  })

  it('never lands on a disabled option', () => {
    expect(nextOption(onlyNew, 'new', 'ArrowRight')).toBeNull()
    expect(nextOption(onlyNew, 'new', 'Home')).toBe('new')
  })
})

describe('classifyFailure', () => {
  it('spots a number that is already on WhatsApp', () => {
    expect(
      classifyFailure({ error: 'register_failed', message: 'This phone number is already registered with WhatsApp.' }),
    ).toBe('already_on_whatsapp')
    expect(classifyFailure({ metaCode: 2388001, message: 'Phone number is currently in use' })).toBe(
      'already_on_whatsapp',
    )
  })

  it('maps Meta permission errors (code 200) to "Meta todavía no habilitó…"', () => {
    expect(classifyFailure({ error: 'subscribe_failed', metaCode: 200 })).toBe('meta_permissions')
    expect(classifyFailure({ metaCode: '200' })).toBe('meta_permissions')
    expect(classifyFailure({ error: 'exchange_failed', message: '(#10) Application does not have permission' })).toBe(
      'meta_permissions',
    )
  })

  it("keeps our server's own cases", () => {
    expect(classifyFailure({ error: 'phone_taken' })).toBe('phone_taken')
    expect(classifyFailure({ error: 'other_number_connected' })).toBe('other_number_connected')
    expect(classifyFailure({ error: 'choose_phone' })).toBe('choose_phone')
    expect(classifyFailure({ error: 'coexistence_disabled' })).toBe('coexistence_disabled')
    expect(classifyFailure({ error: 'not_configured' })).toBe('not_configured')
    expect(classifyFailure({ error: 'module_disabled' })).toBe('not_configured')
    expect(classifyFailure({ error: 'register_failed', metaCode: 133005, message: 'Two step verification PIN Mismatch' })).toBe(
      'register_failed',
    )
  })

  it('falls back to the generic message for anything else', () => {
    expect(classifyFailure({ error: 'save_failed' })).toBe('generic')
    expect(classifyFailure({ error: 'exchange_failed', metaCode: 100, message: 'Invalid code' })).toBe('generic')
    expect(classifyFailure({})).toBe('generic')
  })
})

describe('cancelHint', () => {
  it("turns Meta's current_step into a hint", () => {
    expect(cancelHint('PHONE_NUMBER_VERIFICATION')).toBe('verification')
    expect(cancelHint('PHONE_NUMBER_SETUP')).toBe('phone')
    expect(cancelHint('BUSINESS_ACCOUNT_SELECTION')).toBe('business')
    expect(cancelHint('WABA_SETUP')).toBe('business')
    expect(cancelHint('LOGIN')).toBe('login')
  })

  it('gives no hint for unknown or missing steps', () => {
    expect(cancelHint('SOMETHING_NEW')).toBeNull()
    expect(cancelHint('')).toBeNull()
    expect(cancelHint(null)).toBeNull()
  })
})

describe('looksLikePopupBlocked', () => {
  it('is a blocked window only when FB.login answers fast and Meta sent nothing', () => {
    expect(looksLikePopupBlocked(80, false)).toBe(true)
    expect(looksLikePopupBlocked(POPUP_BLOCKED_MS + 1, false)).toBe(false)
    expect(looksLikePopupBlocked(80, true)).toBe(false)
  })
})

describe('formatPhoneNumber / isValidPin', () => {
  it('shows the number with spaces', () => {
    expect(formatPhoneNumber('+1 829-805-9191')).toBe('+1 829 805 9191')
    expect(formatPhoneNumber('1 (829) 805-9191')).toBe('+1 829 805 9191')
    expect(formatPhoneNumber('')).toBeNull()
    expect(formatPhoneNumber(null)).toBeNull()
  })

  it('accepts only 6-digit PINs', () => {
    expect(isValidPin('123456')).toBe(true)
    expect(isValidPin('12345')).toBe(false)
    expect(isValidPin('12345a')).toBe(false)
  })
})

describe('outcomeAfterCode (FB.login gave a code)', () => {
  it('a code without FINISH is "Meta no completó la conexión", never the generic error', () => {
    expect(outcomeAfterCode(null)).toEqual({ kind: 'error', failure: 'meta_incomplete' })
  })

  it('goes on to /complete only with FINISH', () => {
    expect(outcomeAfterCode({ kind: 'finish' })).toEqual({ kind: 'finish' })
    expect(outcomeAfterCode({ kind: 'finish_coexistence' })).toEqual({ kind: 'finish' })
  })

  it("keeps Meta's own cancel and error", () => {
    expect(outcomeAfterCode({ kind: 'cancel', currentStep: 'PHONE_NUMBER_VERIFICATION' })).toEqual({
      kind: 'cancelled',
      hint: 'verification',
    })
    expect(outcomeAfterCode({ kind: 'error', errorCode: 200, errorMessage: 'Permissions error' })).toEqual({
      kind: 'error',
      failure: 'meta_permissions',
    })
    expect(outcomeAfterCode({ kind: 'error', errorCode: '1', errorMessage: 'boom' })).toEqual({
      kind: 'error',
      failure: 'generic',
    })
  })
})

describe('sanitizePin', () => {
  it('keeps digits only, at most 6', () => {
    expect(sanitizePin('12a3 45')).toBe('12345')
    expect(sanitizePin('12345678')).toBe('123456')
    expect(sanitizePin('abc')).toBe('')
  })
})
