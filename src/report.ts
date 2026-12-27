import type { Escape } from './escapes.ts'
import type { Frame, Notes, Stray } from './evidence.ts'
import { placeOf } from './places.ts'

/** Anything shorter can be a statement that was cut by the end of the app. */
const STUCK_MS = 1000

/**
 * - `write`: the app wrote something in the middle of a transaction, outside of it
 * - `stuck`: the same, or the wait for a second connection, that never got an answer
 * - `commit`: the app asked to commit and PostgreSQL undid the transaction instead
 * - `read`: the app read something in the middle of a transaction, outside of it
 */
export type Problem = 'write' | 'stuck' | 'commit' | 'read'

export interface Finding {
  problem: Problem
  /** Where the transaction started, or null when only libraries were seen. */
  transaction: string | null
  /** Who called the function that started it. */
  transactionFrom: string | null
  /** The statement, such as `INSERT` or, for a connection that never came, `connect`. */
  verb: string
  table: string | null
  /** Where the statement ran. In a `commit`, where the one that failed did. */
  place: string | null
  /** Who called the function that ran it, from another file if there is one. */
  from: string | null
  times: number
  /** How many times the transaction was undone and what was written outside of it stayed. */
  kept: number
  /** How many times the database refused the statement. */
  failed: number
  /** Why PostgreSQL refused the commit: the code of the first error in the transaction. */
  error?: string
}

export interface Report {
  node: string
  connections: number
  transactions: number
  findings: Finding[]
  /** Processes and worker threads of the app whose queries are not here. */
  unwatched: Escape[]
}

const ORDER: readonly Problem[] = ['write', 'stuck', 'commit', 'read']

interface Options {
  folder: string
  endedAt: number
  /** Tables and files that the person accepts. */
  allowed: readonly string[]
  unwatched: Escape[]
}

export function createReport(notes: readonly Notes[], options: Options): Report {
  const { allowed, unwatched, endedAt } = options
  const findings = new Map<string, Finding>()
  const add = (finding: Finding) => {
    const { problem, transaction, transactionFrom, verb, table, place, from } = finding
    if (allowed.some((name) => isAllowed(finding, name))) return
    const key = JSON.stringify([
      problem,
      transaction,
      transactionFrom,
      verb,
      table,
      place,
      from,
      finding.error,
    ])
    const known = findings.get(key)
    if (!known) return void findings.set(key, finding)
    known.times += finding.times
    known.kept += finding.kept
    known.failed += finding.failed
  }
  for (const { frames, end, error, strays } of notes.flatMap(({ found }) => found)) {
    const { place: transaction, from: transactionFrom } = locate(frames, options)
    const base = { transaction, transactionFrom, times: 1, kept: 0, failed: 0 }
    if (end === 'refused') {
      const where = locate(error?.frames ?? [], options)
      add({ ...base, problem: 'commit', verb: 'COMMIT', table: null, ...where, error: error?.code })
    }
    for (const stray of strays) {
      const problem = problemOf(stray, endedAt)
      if (!problem) continue
      const { verb, table, kind, state } = stray
      const isUndone = end === 'rolled back' || end === 'refused'
      add({
        ...base,
        problem,
        verb,
        table,
        ...locate(stray.frames, options),
        kept: Number(kind === 'write' && state === 'done' && isUndone),
        failed: Number(state === 'failed'),
      })
    }
  }
  const sum = (key: 'connections' | 'transactions') =>
    notes.reduce((total, note) => total + note[key], 0)
  return {
    node: notes[0]?.node ?? process.versions.node,
    connections: sum('connections'),
    transactions: sum('transactions'),
    findings: [...findings.values()].sort(
      (a, b) =>
        ORDER.indexOf(a.problem) - ORDER.indexOf(b.problem) ||
        (a.transaction ?? '').localeCompare(b.transaction ?? '') ||
        (a.place ?? '').localeCompare(b.place ?? ''),
    ),
    unwatched,
  }
}

function problemOf({ kind, state, at }: Stray, endedAt: number): Problem | undefined {
  if ((state === 'queued' || state === 'waiting') && endedAt - at > STUCK_MS) return 'stuck'
  return state === 'queued' ? undefined : kind
}

/** The first line of the app, and who called it. */
function locate(frames: readonly Frame[], { folder }: Options) {
  const [first, second] = frames
  const other = frames.find(({ file }) => file !== first?.file) ?? second
  return {
    place: first ? placeOf(first, folder) : null,
    from: other ? placeOf(other, folder) : null,
  }
}

/** `name` is a table, or a file with or without the line. */
function isAllowed({ table, place }: Finding, name: string): boolean {
  const path = name.replaceAll('\\', '/').replace(/^\.\//, '')
  return table === name || place === path || place?.replace(/:\d+$/, '') === path
}
