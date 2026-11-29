// Connecting a different Instagram account (or Facebook Page) purges the
// previous one's data at once, so its posts and reels never show next to
// the new account's and the 30-day purge can't later hit the new data.

import { describe, expect, it, vi } from 'vitest'
import { createFakeDb } from '@/lib/comments/fake-db'
import { purgeBeforeSwitchingAccount } from './data-deletion'

const scheduled = (over: Record<string, unknown>) => ({
  id: `d-${Math.random()}`,
  account_id: 'acc-A',
  platform: 'instagram',
  status: 'scheduled',
  reason: 'disconnected',
  ...over,
})

function setup(rows: Record<string, unknown>[]) {
  const fake = createFakeDb({ meta_data_deletions: rows })
  const purge = vi.fn(async () => ({ posts: 3 }))
  return { fake, purge }
}

describe('purgeBeforeSwitchingAccount', () => {
  it('purges now when another account was disconnected and its purge is pending', async () => {
    const { fake, purge } = setup([scheduled({ platform_user_id: 'ig-old' })])
    const done = await purgeBeforeSwitchingAccount(fake.db, { platform: 'instagram', accountId: 'acc-A', newId: 'ig-new', previousId: null, purge })
    expect(done).toBe(true)
    expect(purge).toHaveBeenCalledWith(fake.db, 'acc-A')
    expect(fake.tables.meta_data_deletions[0]).toMatchObject({ status: 'completed', details: { posts: 3, note: 'other_account_connected' } })
  })

  it('purges when switching accounts without disconnecting first', async () => {
    const { fake, purge } = setup([])
    expect(await purgeBeforeSwitchingAccount(fake.db, { platform: 'instagram', accountId: 'acc-A', newId: 'ig-new', previousId: 'ig-old', purge })).toBe(true)
    expect(purge).toHaveBeenCalledTimes(1)
  })

  it('keeps the history when the same account reconnects', async () => {
    const { fake, purge } = setup([scheduled({ platform_user_id: 'ig-same' })])
    expect(await purgeBeforeSwitchingAccount(fake.db, { platform: 'instagram', accountId: 'acc-A', newId: 'ig-same', previousId: 'ig-same', purge })).toBe(false)
    expect(purge).not.toHaveBeenCalled()
    expect(fake.tables.meta_data_deletions[0]).toMatchObject({ status: 'scheduled' })
  })

  it('a pending deletion request runs even for the same account', async () => {
    const { fake, purge } = setup([scheduled({ platform_user_id: 'ig-same', reason: 'deletion_request' })])
    expect(await purgeBeforeSwitchingAccount(fake.db, { platform: 'instagram', accountId: 'acc-A', newId: 'ig-same', previousId: null, purge })).toBe(true)
    expect(fake.tables.meta_data_deletions[0]).toMatchObject({ status: 'completed' })
  })

  it('only looks at its own account and platform', async () => {
    const { fake, purge } = setup([
      scheduled({ platform_user_id: 'ig-old', account_id: 'acc-B' }),
      scheduled({ platform_user_id: 'page-old', platform: 'messenger' }),
    ])
    expect(await purgeBeforeSwitchingAccount(fake.db, { platform: 'instagram', accountId: 'acc-A', newId: 'ig-new', previousId: null, purge })).toBe(false)
    expect(purge).not.toHaveBeenCalled()
    expect(fake.tables.meta_data_deletions.every((r) => r.status === 'scheduled')).toBe(true)
  })

  it('throws (so the connect is refused) when the purge fails', async () => {
    const { fake } = setup([scheduled({ platform_user_id: 'ig-old' })])
    const purge = vi.fn(async () => {
      throw new Error('boom')
    })
    await expect(
      purgeBeforeSwitchingAccount(fake.db, { platform: 'instagram', accountId: 'acc-A', newId: 'ig-new', previousId: null, purge }),
    ).rejects.toThrow('boom')
    expect(fake.tables.meta_data_deletions[0]).toMatchObject({ status: 'scheduled' })
  })
})
