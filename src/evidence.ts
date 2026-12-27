export interface Frame {
  file: string
  line: number
  column: number
}

export interface Statement {
  /** `INSERT`, `UPDATE`, `SELECT FOR UPDATE`... */
  verb: string
  /** Without a table when it could not be read from the SQL. */
  table: string | null
  kind: 'write' | 'read'
}

/** A statement that ran in the middle of a transaction and was not a part of it. */
export interface Stray extends Statement {
  /** The code of the app that ran it, from the innermost call outwards. */
  frames: Frame[]
  /** When it was asked for, in ms since 1970. */
  at: number
  /**
   * - `done`: the database finished it. A write is saved, whatever the transaction does
   * - `failed`: the database refused it
   * - `waiting`: the database had not answered when the app ended
   * - `queued`: it was still waiting for a free connection when the app ended
   */
  state: 'done' | 'failed' | 'waiting' | 'queued'
}

/** What happened to a transaction in which there is something to tell. */
export interface Transaction {
  /** The code that started it, or the first code of the app that ran inside it. */
  frames: Frame[]
  /** `refused`: the app asked to commit and PostgreSQL undid everything instead. */
  end: 'committed' | 'rolled back' | 'refused' | 'open'
  /** The first statement that failed inside it, which is why a commit is refused. */
  error?: { code: string; frames: Frame[] }
  strays: Stray[]
}

/** What one process or worker thread writes. */
export interface Notes {
  pid: number
  node: string
  /** How many connections to PostgreSQL and transactions were seen. */
  connections: number
  transactions: number
  found: Transaction[]
}

export const DIR_VARIABLE = 'HALFSAVED_DIR'
