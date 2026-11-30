import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { catalogSearchTerm, searchAttachments } from './attachments'

describe('catalogSearchTerm', () => {
  it('drops the characters that would change a PostgREST .or() filter', () => {
    expect(catalogSearchTerm('corte, (barba)')).toBe('corte barba')
    expect(catalogSearchTerm('x%,account_id.neq.0')).toBe('x account_id.neq.0')
    expect(catalogSearchTerm('a*"b\'c\\d')).toBe('a b c d')
    expect(catalogSearchTerm('x'.repeat(300))).toHaveLength(100)
  })
})

describe('searchAttachments', () => {
  it('builds the filter from the cleaned term and never queries an empty one', async () => {
    const or = vi.fn(() => ({ limit: async () => ({ data: [], error: null }) }))
    const db = {
      from: () => ({ select: () => ({ eq: () => ({ or }) }) }),
    } as unknown as SupabaseClient
    await searchAttachments(db, 'acct-1', 'corte),id.neq.(0')
    expect(or).toHaveBeenCalledWith('name.ilike.%corte id.neq. 0%,description.ilike.%corte id.neq. 0%')
    or.mockClear()
    expect(await searchAttachments(db, 'acct-1', ',()*')).toEqual([])
    expect(or).not.toHaveBeenCalled()
  })
})
