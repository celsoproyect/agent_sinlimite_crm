import type { SupabaseClient } from '@supabase/supabase-js'
import { drainPendingAutomations } from '@/lib/automations/drain-pending'
import { autoLoseStaleDeals } from '@/lib/deals/auto-lose'
import { sendDueWeeklySummaries } from '@/lib/reports/weekly-summary'
import { checkPlanAlerts } from '@/lib/plans/alerts'
import { reassignUnanswered } from '@/lib/assignment/server'
import { refreshExpiringInstagramTokens } from '@/lib/instagram/connection'
import { drainInstagramDmQueue } from '@/lib/instagram/comments'
import { purgeDueInstagramDeletions } from '@/lib/instagram/data-deletion'
import { backfillTelegramSecrets } from '@/lib/telegram/secrets'

type Timers = Record<string, ReturnType<typeof setInterval> | undefined>

/** Run `job` every `seconds`, at most one run at a time, once per process. */
function every(key: string, seconds: number, job: () => Promise<unknown>) {
  const g = globalThis as { __serverSchedulers?: Timers }
  const timers = (g.__serverSchedulers ??= {})
  if (timers[key]) return

  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      await job()
    } catch (err) {
      console.error(`[scheduler:${key}] run failed:`, err)
    } finally {
      running = false
    }
  }
  timers[key] = setInterval(tick, seconds * 1000)
  timers[key]?.unref?.()
}

/** Run `job` once, `delaySeconds` after start, once per process. */
function once(key: string, delaySeconds: number, job: () => Promise<unknown>) {
  const g = globalThis as { __serverSchedulers?: Timers }
  const timers = (g.__serverSchedulers ??= {})
  if (timers[key]) return
  timers[key] = setTimeout(() => {
    job().catch((err) => console.error(`[scheduler:${key}] run failed:`, err))
  }, delaySeconds * 1000)
  timers[key]?.unref?.()
}

/**
 * Background jobs that need no external cron, started from
 * `instrumentation.ts` next to the booking reminders (production only):
 *
 * - automations parked on a Wait step resume every minute
 *   (`/api/automations/cron` still works for an external pinger);
 * - stale open deals are closed as lost every hour, for pipelines that
 *   set `auto_lose_days`;
 * - the weekly owner summary goes to Telegram on Monday morning
 *   (checked every 15 minutes, deduped by `weekly_report_sent_at`);
 * - plan alerts (80%/100% of a limit, expiring, past due, suspended)
 *   are checked every hour, deduped by `plan_alerts`;
 * - automatically assigned chats nobody answered in the owner's minutes
 *   move to the next teammate (module `auto_assign`), every minute;
 * - Instagram tokens (60 days) are extended every 6 hours once they are
 *   within 15 days of expiring (module `instagram`);
 * - once per process, ~90s after start (so a rolling deploy's old
 *   container has stopped), old plaintext Telegram bot tokens are
 *   encrypted and webhook secrets hashed (idempotent; readers accept
 *   both forms meanwhile).
 */
export function startServerSchedulers(getAdmin: () => SupabaseClient) {
  every('automations', 60, async () => {
    const processed = await drainPendingAutomations(getAdmin())
    if (processed > 0) console.log('[automations] resumed', processed)
  })
  every('deal-auto-lose', 60 * 60, async () => {
    const closed = await autoLoseStaleDeals(getAdmin())
    if (closed > 0) console.log('[deals/auto-lose] closed', closed)
  })
  every('weekly-summary', 15 * 60, async () => {
    const sent = await sendDueWeeklySummaries(getAdmin())
    if (sent > 0) console.log('[weekly-summary] sent', sent)
  })
  every('plan-alerts', 60 * 60, async () => {
    const sent = await checkPlanAlerts(getAdmin())
    if (sent > 0) console.log('[plan-alerts] sent', sent)
  })
  every('reassign-unanswered', 60, async () => {
    const moved = await reassignUnanswered(getAdmin())
    if (moved > 0) console.log('[assignment] reassigned', moved)
  })
  every('instagram-tokens', 6 * 60 * 60, async () => {
    const refreshed = await refreshExpiringInstagramTokens(getAdmin())
    if (refreshed > 0) console.log('[instagram] refreshed tokens', refreshed)
  })
  // Instagram data of disconnected accounts, 30 days later (migration 084).
  // Runs whatever the module switches say: it's a privacy promise.
  every('instagram-data-deletions', 60 * 60, async () => {
    const done = await purgeDueInstagramDeletions(getAdmin())
    if (done > 0) console.log('[instagram] data deletions completed', done)
  })
  // Private replies that waited for the hourly DM limit (migration 082).
  every('instagram-dm-queue', 60, async () => {
    const sent = await drainInstagramDmQueue(getAdmin())
    if (sent > 0) console.log('[instagram] queued DMs sent', sent)
  })
  once('telegram-secrets-backfill', 90, async () => {
    const changed = await backfillTelegramSecrets(getAdmin())
    if (changed > 0) console.log('[telegram] secrets upgraded on', changed, 'row(s)')
  })
}
