import { describe, expect, it } from 'vitest'

import { onboardingReplyCap } from './agent-defaults'

describe('onboardingReplyCap', () => {
  it('is unlimited by default', () => {
    expect(onboardingReplyCap({})).toBeNull()
    expect(onboardingReplyCap({ ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION: '' })).toBeNull()
  })

  it('takes an opt-in cap within 1..20', () => {
    expect(onboardingReplyCap({ ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION: '8' })).toBe(8)
    expect(onboardingReplyCap({ ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION: '99' })).toBe(20)
  })

  it('treats invalid or off values as unlimited', () => {
    for (const v of ['0', 'off', 'abc', '-2', 'unlimited']) {
      expect(onboardingReplyCap({ ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION: v })).toBeNull()
    }
  })
})
