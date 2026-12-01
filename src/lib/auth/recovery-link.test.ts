import { describe, expect, it } from 'vitest'

import { callbackRecoveryError, parseRecoveryLink } from './recovery-link'

describe('parseRecoveryLink', () => {
  it('reads the implicit-flow session from the fragment', () => {
    expect(parseRecoveryLink('#access_token=a&refresh_token=r&type=recovery&expires_in=3600', '')).toEqual({
      kind: 'tokens',
      accessToken: 'a',
      refreshToken: 'r',
    })
  })

  it('reads a token_hash link (custom template)', () => {
    expect(parseRecoveryLink('', '?token_hash=abc&type=recovery')).toEqual({ kind: 'token_hash', tokenHash: 'abc' })
    expect(parseRecoveryLink('', '?token_hash=abc')).toEqual({ kind: 'token_hash', tokenHash: 'abc' })
    expect(parseRecoveryLink('', '?token_hash=abc&type=signup')).toEqual({ kind: 'none' })
  })

  it("maps Supabase's errors and the callback's own", () => {
    expect(parseRecoveryLink('#error=access_denied&error_code=otp_expired&error_description=x', '')).toEqual({
      kind: 'error',
      reason: 'expired',
    })
    expect(parseRecoveryLink('', '?error=expired')).toEqual({ kind: 'error', reason: 'expired' })
    expect(parseRecoveryLink('', '?error=link')).toEqual({ kind: 'error', reason: 'invalid' })
    expect(parseRecoveryLink('#error=server_error', '')).toEqual({ kind: 'error', reason: 'invalid' })
  })

  it('an error in the fragment wins over tokens', () => {
    expect(parseRecoveryLink('#error_code=otp_expired&access_token=a&refresh_token=r', '').kind).toBe('error')
  })

  it('nothing in the URL leaves it to the cookie session', () => {
    expect(parseRecoveryLink('', '')).toEqual({ kind: 'none' })
    expect(parseRecoveryLink('#access_token=a', '')).toEqual({ kind: 'none' })
  })
})

describe('callbackRecoveryError', () => {
  it('expired codes say expired, the rest link', () => {
    expect(callbackRecoveryError('otp_expired')).toBe('expired')
    expect(callbackRecoveryError(null, 'flow_state_expired')).toBe('expired')
    expect(callbackRecoveryError(null, 'bad_code_verifier')).toBe('link')
    expect(callbackRecoveryError(null, null)).toBe('link')
  })
})
