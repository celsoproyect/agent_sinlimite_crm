// ============================================================
// Meta's messaging windows for Instagram and Messenger:
//   * within 24 hours of the customer's last message the business can
//     write anything (messaging_type RESPONSE);
//   * from 24 hours to 7 days, only a person may answer, tagged
//     HUMAN_AGENT (needs the "Human Agent" permission in App Review);
//   * after 7 days nothing can be sent until the customer writes again.
// Pure, so it is unit-tested.
// ============================================================

const HOUR_MS = 60 * 60 * 1000
export const STANDARD_WINDOW_MS = 24 * HOUR_MS
export const HUMAN_AGENT_WINDOW_MS = 7 * 24 * HOUR_MS

export type MessagingWindow = 'open' | 'human_agent' | 'closed'

export function messagingWindow(lastCustomerAt: string | Date | null | undefined, now: Date = new Date()): MessagingWindow {
  if (!lastCustomerAt) return 'closed'
  const at = typeof lastCustomerAt === 'string' ? new Date(lastCustomerAt) : lastCustomerAt
  const age = now.getTime() - at.getTime()
  if (Number.isNaN(age)) return 'closed'
  if (age <= STANDARD_WINDOW_MS) return 'open'
  if (age <= HUMAN_AGENT_WINDOW_MS) return 'human_agent'
  return 'closed'
}

/** Send API fields for a message from a person on the team. */
export function humanReplyFields(window: MessagingWindow): { messaging_type: 'RESPONSE' } | { messaging_type: 'MESSAGE_TAG'; tag: 'HUMAN_AGENT' } {
  return window === 'human_agent' ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : { messaging_type: 'RESPONSE' }
}
