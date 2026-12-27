import type { Asker } from './asked.ts'
import type { Frame, Stray } from './evidence.ts'
import type { Scope } from './flow.ts'
import { Messages, readErrorCode, readTexts } from './protocol.ts'
import { isCommit, isSetup, readStatement } from './sql.ts'

/** A transaction while it runs. */
export interface Live extends Scope {
  frames: Frame[]
  end: 'committed' | 'rolled back' | 'refused' | 'open'
  error?: { code: string; frames: Frame[] }
  strays: Stray[]
}

interface Sent {
  sql: string
  frames: Frame[]
  /** Where it should be written down when it ran outside of a transaction. */
  strays: Stray[]
}

/** What is sent until the server says that it is ready for more. */
interface Round {
  statements: Sent[]
  /** How many were answered. */
  done: number
  failed: boolean
}

interface Events {
  /** Who asked for the statement that is being sent. Without scopes when that is not known. */
  askerOf: (sql: string) => Asker
  started: (live: Live) => void
  /** There is something new for the report. */
  changed: () => void
}

/** Follows one connection to PostgreSQL by what goes through it. */
export class Connection {
  live: Live | undefined
  /**
   * Whether it has already answered something. Before that, it can only be working for who opened
   * it, even if the driver asks for the types of the database first.
   */
  isUsed = false
  readonly #events: Events
  /** Prepared statements by name. */
  readonly #prepared = new Map<string, { sql: string; strays: Stray[]; frames: Frame[] }>()
  readonly #rounds: Round[] = []
  #writing: Round = newRound()
  /** Written by this transaction or statement, which only counts when it is committed. */
  #pending: Stray[] = []
  /** What was found in the last chunk that was sent. */
  #accused: [live: Live, stray: Stray][] = []
  /** Prepared for a statement that was not run yet. */
  #unbound: Stray[] = []
  readonly #out = new Messages('QPBSF', (type, body) => this.#sent(type, body))
  readonly #in = new Messages('CEZIs', (type, body) => this.#received(type, body))

  constructor(events: Events) {
    this.#events = events
  }

  write(chunk: Buffer): void {
    this.#accused = []
    const before = this.#rounds.length
    this.#out.feed(chunk)
    const rounds = this.#rounds.length - before
    const isNextStarted = this.#writing.statements.length > 0 || this.#unbound.length > 0
    // Version 3 of `postgres` puts together what many asked for, and only one of them is known.
    if (rounds > 1 || (rounds === 1 && isNextStarted)) this.#acquit()
  }

  read(chunk: Buffer): void {
    this.#in.feed(chunk)
  }

  close(): void {
    for (const { statements, done } of this.#rounds) {
      for (const { strays } of statements.slice(done))
        for (const stray of strays) stray.state = 'failed'
    }
    this.#rounds.length = 0
    for (const stray of this.#pending) stray.state = 'failed'
    this.#pending = []
    if (this.live) this.#finish('rolled back')
    this.#events.changed()
  }

  #sent(type: string, body: Buffer): void {
    if (type === 'Q') {
      this.#writing.statements.push(this.#look(readTexts(body, 1)[0] ?? ''))
      this.#endRound()
    } else if (type === 'P') {
      const [name = '', sql = ''] = readTexts(body, 2)
      // Some drivers only run it after an answer, when nobody knows who asked for it any more.
      const { strays, frames } = this.#look(sql)
      this.#unbound = strays
      this.#prepared.set(name, { sql, strays, frames })
    } else if (type === 'B') {
      const [, name = ''] = readTexts(body, 2)
      const prepared = this.#prepared.get(name)
      if (!prepared) return
      const { sql, strays, frames } = prepared
      // The next time it runs, somebody else may have asked.
      this.#prepared.set(name, { sql, strays: [], frames: [] })
      const sent = strays.length || frames.length ? { sql, strays, frames } : this.#look(sql)
      this.#unbound = []
      this.#writing.statements.push(sent)
    } else {
      // Sync, or a call of a function.
      this.#endRound()
    }
  }

  #endRound(): void {
    this.#rounds.push(this.#writing)
    this.#writing = newRound()
  }

  /** Finds out whether a statement that is being sent should be in a transaction and is not. */
  #look(sql: string): Sent {
    const { frames, scopes } = this.#events.askerOf(sql)
    if (this.live?.isNew && !isSetup(sql)) use(this.live, frames)
    const sent: Sent = { sql, frames, strays: [] }
    // Inside of a nested transaction, the app can still use the outer one.
    const own = this.live ? scopes.indexOf(this.live) : -1
    const outer = (own < 0 ? scopes : scopes.slice(0, own)) as Live[]
    if (!outer.length) return sent
    const statement = readStatement(sql)
    if (!statement) return sent
    const at = Date.now()
    for (const live of outer) {
      use(live, frames.slice(-1))
      const stray: Stray = { ...statement, frames, state: 'waiting', at }
      live.strays.push(stray)
      this.#accused.push([live, stray])
      sent.strays.push(stray)
    }
    this.#events.changed()
    return sent
  }

  #acquit(): void {
    for (const [live, stray] of this.#accused) live.strays.splice(live.strays.indexOf(stray), 1)
    this.#events.changed()
  }

  #received(type: string, body: Buffer): void {
    const round = this.#rounds[0]
    if (type === 'E') for (const stray of this.#unbound.splice(0)) stray.state = 'failed'
    if (!round) return
    if (type === 'Z') {
      this.#rounds.shift()
      this.isUsed = true
      this.#ready(String.fromCharCode(body[0]!), round)
      return
    }
    const sent = round.statements[Math.min(round.done, round.statements.length - 1)]
    if (type === 'E') {
      round.failed = true
      for (const { strays } of round.statements) for (const stray of strays) stray.state = 'failed'
      if (this.live && !this.live.error) {
        this.live.error = { code: readErrorCode(body), frames: sent?.frames ?? [] }
      }
      return
    }
    // A simple query can have many statements in it, and each one is answered.
    round.done++
    if (type !== 'C' || !sent) return
    const [tag = ''] = readTexts(body, 1)
    if (!this.live && /^(?:BEGIN|START TRANSACTION)$/.test(tag)) this.#begin(sent)
    else if (this.live && tag === 'COMMIT') this.live.end = 'committed'
    else if (this.live && tag === 'ROLLBACK') {
      // It is also the answer to ROLLBACK TO SAVEPOINT, after which the transaction goes on.
      this.live.end = isCommit(sent.sql) ? 'refused' : 'rolled back'
      if (/\bTO\b/i.test(sent.sql)) delete this.live.error
    }
  }

  #begin({ frames }: Sent): void {
    this.live = { isOpen: true, isNew: true, frames, end: 'open', strays: [] }
    this.#events.started(this.live)
  }

  /** `status` is I outside of a transaction, T inside, and E inside of one that failed. */
  #ready(status: string, round: Round): void {
    const strays = round.failed ? [] : round.statements.flatMap(({ strays }) => strays)
    this.#pending.push(...strays)
    if (status !== 'I') return
    const isSaved = !this.live || this.live.end === 'committed'
    for (const stray of this.#pending) {
      stray.state = isSaved || stray.kind === 'read' ? 'done' : 'failed'
    }
    if (this.#pending.length) this.#events.changed()
    this.#pending = []
    if (this.live) this.#finish(this.live.end === 'open' ? 'rolled back' : this.live.end)
  }

  #finish(end: Live['end']): void {
    const live = this.live!
    live.isOpen = false
    live.end = end
    this.live = undefined
    this.#events.changed()
  }
}

/** The app has started to use the transaction. */
function use(live: Live, frames: Frame[]): void {
  live.isNew = false
  // When only libraries were seen around BEGIN, this is as close as it gets.
  if (!live.frames.length) live.frames = frames
}

const newRound = (): Round => ({ statements: [], done: 0, failed: false })
