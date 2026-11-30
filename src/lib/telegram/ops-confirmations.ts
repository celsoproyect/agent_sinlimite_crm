// ============================================================
// Two-step confirmation for the owner assistant's destructive agenda
// actions (cancel, move, and any create/move that overrides a clash).
//
// The assistant reads text other people wrote (customer names and notes
// the AI saved, Google Calendar titles anyone can invite the owner to),
// so a write must never happen in the same turn the model decided on it.
// The first tool call only parks a pending action and the server itself
// appends the question to the reply, so the owner always sees exactly
// what would change. It runs only when:
//   - the model asks again with confirm/force true,
//   - in the owner's very NEXT message (a later webhook update, never the
//     same turn or one further on),
//   - that message reads as a yes ("sí", "dale", "confírmalo"…),
//   - within 10 minutes, and for the same booking/time.
//
// Kept in memory per account and mirrored to `telegram_ops_state`
// (migration 091) after every turn, so a pending "¿confirmas?" survives a
// restart or deploy. Before 091 it is memory only (asked again after a
// restart).
// ============================================================

export const CONFIRMATION_TTL_MS = 10 * 60_000

export type PendingKind = 'cancel' | 'move' | 'create'

export interface PendingAction {
  kind: PendingKind
  /** What must match on the confirming call (booking id + slot…). */
  key: string
  /** One line shown to the owner. */
  summary: string
  turn: number
  at: number
}

/** One owner message being answered. */
export interface OpsTurn {
  accountId: string
  turn: number
  userMessage: string
  now: number
}

interface AccountState {
  turn: number
  pending: PendingAction[]
}

const g = globalThis as { __opsConfirmations?: Map<string, AccountState> }
const store = (g.__opsConfirmations ??= new Map<string, AccountState>())

function state(accountId: string): AccountState {
  let s = store.get(accountId)
  if (!s) {
    s = { turn: 0, pending: [] }
    store.set(accountId, s)
  }
  return s
}

/** Start a new owner turn: bumps the account's counter and drops pending
 *  actions that can no longer be confirmed (older than the previous turn
 *  or past the TTL). */
export function beginOpsTurn(accountId: string, userMessage: string, now: number = Date.now()): OpsTurn {
  const s = state(accountId)
  s.turn += 1
  s.pending = s.pending.filter((p) => p.turn >= s.turn - 1 && now - p.at < CONFIRMATION_TTL_MS)
  return { accountId, turn: s.turn, userMessage, now }
}

/** Park an action until the owner confirms it in their next message.
 *  Replaces an earlier pending action of the same kind and key. */
export function requestConfirmation(turn: OpsTurn, action: { kind: PendingKind; key: string; summary: string }): void {
  const s = state(turn.accountId)
  s.pending = s.pending.filter((p) => !(p.kind === action.kind && p.key === action.key))
  s.pending.push({ ...action, turn: turn.turn, at: turn.now })
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const YES_WORDS = new Set([
  'si', 'sii', 'siii', 'ok', 'okay', 'okey', 'oki', 'dale', 'claro', 'correcto', 'confirmo', 'confirmado', 'confirmada',
  'confirma', 'confirmalo', 'confirmala', 'adelante', 'procede', 'hazlo', 'perfecto', 'listo', 'exacto', 'va', 'vale',
  'yes', 'yep', 'yeah', 'sure', 'confirm', 'confirmed', 'proceed', 'go',
])
/** The action verb itself ("cancélala") is a yes only as a short answer:
 *  "cancela todas las de hoy" is a new request, not a confirmation. */
const YES_VERBS = new Set(['cancela', 'cancelala', 'cancelalo', 'mueve', 'muevela', 'muevelo', 'agenda', 'agendala', 'agendalo', 'reserva', 'reservala'])
const YES_PHRASES = ['de acuerdo', 'do it', 'go ahead', 'esta bien', 'por favor si', 'si por favor']

/** Does the owner's message read as a yes? Strict on purpose: a "no",
 *  or a new question, never confirms. */
export function looksLikeConfirmation(text: string): boolean {
  const t = normalize(text)
  if (!t || t.length > 120) return false
  const words = t.split(' ')
  if (['no', 'nope', 'nah', 'espera', 'wait', 'mejor'].includes(words[0])) return false
  if (YES_WORDS.has(words[0])) return true
  if (YES_VERBS.has(words[0]) && words.length <= 2) return true
  return YES_PHRASES.some((p) => t.startsWith(p))
}

export type ConfirmationCheck =
  | { ok: true; action: PendingAction }
  | { ok: false; reason: 'none' | 'same_turn' | 'not_a_yes' }

/**
 * Consume the pending action this call confirms, if it may run now:
 * parked in the previous turn, still fresh, same kind and key, and the
 * owner's current message is a yes.
 */
export function takeConfirmed(turn: OpsTurn | undefined, kind: PendingKind, key: string): ConfirmationCheck {
  if (!turn) return { ok: false, reason: 'none' }
  const s = state(turn.accountId)
  const match = s.pending.find((p) => p.kind === kind && p.key === key && turn.now - p.at < CONFIRMATION_TTL_MS)
  if (!match) return { ok: false, reason: 'none' }
  if (match.turn === turn.turn) return { ok: false, reason: 'same_turn' }
  if (match.turn !== turn.turn - 1) return { ok: false, reason: 'none' }
  if (!looksLikeConfirmation(turn.userMessage)) return { ok: false, reason: 'not_a_yes' }
  s.pending = s.pending.filter((p) => p !== match)
  return { ok: true, action: match }
}

/** Questions parked during this turn, to append to the reply verbatim. */
export function confirmationsAskedIn(turn: OpsTurn | undefined): string[] {
  if (!turn) return []
  return state(turn.accountId)
    .pending.filter((p) => p.turn === turn.turn)
    .map((p) => p.summary)
}

type StateDb = { from: (table: string) => any } // eslint-disable-line @typescript-eslint/no-explicit-any

function isMissingTable(err: { code?: string } | null | undefined): boolean {
  return err?.code === '42P01' || err?.code === 'PGRST205'
}

/** Load the account's saved state when this process has none yet (after a
 *  restart). Best-effort: a failure leaves the in-memory state. */
export async function hydrateOpsConfirmations(db: StateDb, accountId: string): Promise<void> {
  if (store.has(accountId)) return
  try {
    const { data, error } = await db
      .from('telegram_ops_state')
      .select('state')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      if (!isMissingTable(error)) console.error('[ops confirmations] load failed:', error)
      return
    }
    const raw = (data as { state?: unknown } | null)?.state as Partial<AccountState> | undefined
    if (!raw || typeof raw.turn !== 'number' || !Array.isArray(raw.pending)) return
    const pending = raw.pending.filter(
      (p): p is PendingAction =>
        !!p &&
        typeof p === 'object' &&
        ['cancel', 'move', 'create'].includes((p as PendingAction).kind) &&
        typeof (p as PendingAction).key === 'string' &&
        typeof (p as PendingAction).summary === 'string' &&
        typeof (p as PendingAction).turn === 'number' &&
        typeof (p as PendingAction).at === 'number',
    )
    if (!store.has(accountId)) store.set(accountId, { turn: raw.turn, pending })
  } catch (err) {
    console.error('[ops confirmations] load failed:', err)
  }
}

/** Save the account's state after a turn. Best-effort. */
export async function persistOpsConfirmations(db: StateDb, accountId: string): Promise<void> {
  const s = store.get(accountId)
  if (!s) return
  try {
    const { error } = await db
      .from('telegram_ops_state')
      .upsert({ account_id: accountId, state: s, updated_at: new Date().toISOString() }, { onConflict: 'account_id' })
    if (error && !isMissingTable(error)) console.error('[ops confirmations] save failed:', error)
  } catch (err) {
    console.error('[ops confirmations] save failed:', err)
  }
}

export function __resetOpsConfirmationsForTests(): void {
  store.clear()
}
