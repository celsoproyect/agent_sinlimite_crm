import { describe, expect, it } from 'vitest'

import { passwordChangeFlag } from './password-flag'

describe('passwordChangeFlag', () => {
  it('reads app_metadata first and enforces it', () => {
    expect(passwordChangeFlag({ app_metadata: { must_change_password: true }, user_metadata: { must_change_password: false } }))
      .toEqual({ required: true, enforced: true })
    expect(passwordChangeFlag({ app_metadata: { must_change_password: false }, user_metadata: { must_change_password: true } }))
      .toEqual({ required: false, enforced: false })
  })

  it('falls back to user_metadata without enforcing (logins made before)', () => {
    expect(passwordChangeFlag({ app_metadata: {}, user_metadata: { must_change_password: true } }))
      .toEqual({ required: true, enforced: false })
    expect(passwordChangeFlag({ app_metadata: {}, user_metadata: {} })).toEqual({ required: false, enforced: false })
    expect(passwordChangeFlag(null)).toEqual({ required: false, enforced: false })
  })
})
