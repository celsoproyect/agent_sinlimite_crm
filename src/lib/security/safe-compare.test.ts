import { describe, expect, it } from 'vitest'

import { safeEqual } from './safe-compare'

describe('safeEqual', () => {
  it('matches equal strings only', () => {
    expect(safeEqual('token-123', 'token-123')).toBe(true)
    expect(safeEqual('token-123', 'token-124')).toBe(false)
    expect(safeEqual('short', 'a-much-longer-value')).toBe(false)
  })

  it('never matches missing or empty values', () => {
    expect(safeEqual('', '')).toBe(false)
    expect(safeEqual(null, null)).toBe(false)
    expect(safeEqual(undefined, 'x')).toBe(false)
    expect(safeEqual('x', null)).toBe(false)
  })
})
