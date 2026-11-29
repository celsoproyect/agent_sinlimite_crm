// In-memory stand-in for the slice of PostgREST the comment engines use
// (insert/upsert/select/update with eq, neq, in, gte, is, like, or, order,
// limit, single/maybeSingle). Only for tests: it never touches the network.

import type { SupabaseClient } from '@supabase/supabase-js'

export type Row = Record<string, unknown>
type Filter = (row: Row) => boolean

export interface FakeDb {
  db: SupabaseClient
  tables: Record<string, Row[]>
  /** `table` → the column lists that are unique together (23505 on a clash). */
  unique: Record<string, string[][]>
  /** `table` → columns that don't exist yet (42703), to simulate a pending migration. */
  missingColumns: Record<string, string[]>
}

let seq = 0

function parseOr(expr: string): Filter {
  // `a.is.null,a.not.in.(x,y),a.eq.v`
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of expr) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur) parts.push(cur)
  const tests = parts.map((p): Filter => {
    const m = /^(\w+)\.(not\.)?(is|eq|in)\.(.+)$/.exec(p)
    if (!m) throw new Error(`fake db: unsupported or() part ${p}`)
    const [, col, not, op, raw] = m
    let test: Filter
    if (op === 'is') test = (r) => (r[col] ?? null) === null
    else if (op === 'eq') test = (r) => String(r[col]) === raw
    else {
      const list = raw.replace(/^\(|\)$/g, '').split(',')
      test = (r) => r[col] !== null && r[col] !== undefined && list.includes(String(r[col]))
    }
    return not ? (r) => !test(r) : test
  })
  return (r) => tests.some((t) => t(r))
}

export function createFakeDb(seed: Record<string, Row[]> = {}): FakeDb {
  const state: FakeDb = { db: null as unknown as SupabaseClient, tables: seed, unique: {}, missingColumns: {} }

  function from(table: string) {
    const filters: Filter[] = []
    let op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select'
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {}
    let payload: Row | Row[] | null = null
    let returning = false
    let limitN: number | null = null
    let order: { col: string; asc: boolean } | null = null
    const rows = () => (state.tables[table] ??= [])

    function missing(cols: string[]) {
      const gone = state.missingColumns[table] ?? []
      const col = cols.find((c) => gone.includes(c))
      return col ? { code: '42703', message: `column ${table}.${col} does not exist` } : null
    }

    function run(): { data: Row[] | null; error: { code: string; message: string } | null } {
      if (op === 'upsert') {
        const list = Array.isArray(payload) ? payload : [payload as Row]
        const err = missing(list.flatMap((r) => Object.keys(r)))
        if (err) return { data: null, error: err }
        const keys = (upsertOpts.onConflict ?? 'id').split(',').map((c) => c.trim())
        const out: Row[] = []
        for (const r of list) {
          const hit = rows().find((x) => keys.every((c) => x[c] === r[c]))
          if (hit) {
            if (!upsertOpts.ignoreDuplicates) {
              Object.assign(hit, r)
              out.push(hit)
            }
            continue
          }
          const row: Row = { id: `${table}-${++seq}`, created_at: new Date().toISOString(), ...r }
          rows().push(row)
          out.push(row)
        }
        return { data: out, error: null }
      }
      if (op === 'insert') {
        const list = Array.isArray(payload) ? payload : [payload as Row]
        const err = missing(list.flatMap((r) => Object.keys(r)))
        if (err) return { data: null, error: err }
        const out: Row[] = []
        for (const r of list) {
          const row: Row = { id: `${table}-${++seq}`, created_at: new Date().toISOString(), ...r }
          for (const cols of state.unique[table] ?? []) {
            if (rows().some((x) => cols.every((c) => x[c] === row[c]))) {
              return { data: null, error: { code: '23505', message: 'duplicate key value' } }
            }
          }
          rows().push(row)
          out.push(row)
        }
        return { data: out, error: null }
      }
      let matched = rows().filter((r) => filters.every((f) => f(r)))
      if (op === 'update') {
        const err = missing(Object.keys(payload as Row))
        if (err) return { data: null, error: err }
        for (const r of matched) Object.assign(r, payload)
        return { data: matched, error: null }
      }
      if (op === 'delete') {
        state.tables[table] = rows().filter((r) => !matched.includes(r))
        return { data: matched, error: null }
      }
      if (order) {
        const { col, asc } = order
        matched = [...matched].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1))
      }
      if (limitN !== null) matched = matched.slice(0, limitN)
      return { data: matched, error: null }
    }

    const b = {
      select: (cols?: string) => {
        if (op === 'select') {
          const err = cols && cols !== '*' ? missing(cols.split(',').map((c) => c.trim())) : null
          if (err) filters.push(() => false)
          if (err) (b as { _err?: unknown })._err = err
        } else returning = true
        return b
      },
      insert: (p: Row | Row[]) => {
        op = 'insert'
        payload = p
        return b
      },
      upsert: (p: Row | Row[], o: { onConflict?: string; ignoreDuplicates?: boolean } = {}) => {
        op = 'upsert'
        payload = p
        upsertOpts = o
        return b
      },
      update: (p: Row) => {
        op = 'update'
        payload = p
        return b
      },
      delete: () => {
        op = 'delete'
        return b
      },
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), b),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), b),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b),
      gte: (c: string, v: string) => (filters.push((r) => String(r[c]) >= v), b),
      lte: (c: string, v: string) => (filters.push((r) => String(r[c]) <= v), b),
      like: (c: string, pattern: string) => {
        const escape = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const re = new RegExp('^' + pattern.split('%').map(escape).join('.*') + '$')
        filters.push((r) => typeof r[c] === 'string' && re.test(r[c] as string))
        return b
      },
      is: (c: string, v: null) => (filters.push((r) => (r[c] ?? null) === v), b),
      contains: (c: string, v: unknown[]) =>
        (filters.push((r) => Array.isArray(r[c]) && v.every((x) => (r[c] as unknown[]).includes(x))), b),
      or: (expr: string) => (filters.push(parseOr(expr)), b),
      order: (col: string, o?: { ascending?: boolean }) => ((order = { col, asc: o?.ascending !== false }), b),
      limit: (n: number) => ((limitN = n), b),
      single: async () => {
        const res = settle()
        if (res.error) return res
        return res.data?.length === 1 ? { data: res.data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'rows' } }
      },
      maybeSingle: async () => {
        const res = settle()
        if (res.error) return res
        return { data: res.data?.[0] ?? null, error: null }
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        try {
          const res = settle()
          return Promise.resolve(op !== 'select' && !returning ? { data: null, error: res.error } : res).then(resolve, reject)
        } catch (e) {
          return Promise.reject(e).then(resolve, reject)
        }
      },
    }
    function settle() {
      const pending = (b as { _err?: { code: string; message: string } })._err
      if (pending) return { data: null, error: pending }
      return run()
    }
    return b
  }

  state.db = { from } as unknown as SupabaseClient
  return state
}
