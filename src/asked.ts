/**
 * Version 4 of `postgres` puts together what many parts of the app asked for, and sends it later.
 * It says who asked through diagnostics channels, which it calls while that code runs.
 */
import { tracingChannel } from 'node:diagnostics_channel'
import type { Frame } from './evidence.ts'
import { framesNow, scopesNow, type Scope } from './flow.ts'

export interface Asker {
  scopes: Scope[]
  frames: Frame[]
}

interface QueryContext {
  query?: string
  /** When it was given to the socket, which happens right after this is written. */
  sent?: number | null
}

interface TransactionContext {
  /** Known when a connection was found, right before BEGIN is sent. */
  connection?: number | null
}

const queries = new Map<QueryContext, Asker>()
const transactions = new Map<TransactionContext, Asker>()

export function watchAskers(): void {
  follow('postgres:query', queries)
  follow('postgres:transaction', transactions)
}

function follow<Context extends object>(name: string, askers: Map<Context, Asker>): void {
  const forget = (context: object) => void askers.delete(context as Context)
  const ignore = () => {}
  tracingChannel(name).subscribe({
    start(context) {
      askers.set(context as Context, { scopes: scopesNow(), frames: framesNow() })
    },
    end: ignore,
    asyncStart: forget,
    asyncEnd: ignore,
    error: forget,
  })
}

/** Who asked for a statement that is being sent now. */
export function takeAsker(sql: string): Asker | undefined {
  for (const [context, asker] of queries) {
    if (context.sent == null || context.query !== sql) continue
    queries.delete(context)
    return asker
  }
  // When two start together, it can't be known which one this is.
  const ready = [...transactions].filter(([{ connection }]) => connection != null)
  if (ready.length !== 1 || !/^begin\b/i.test(sql)) return undefined
  const [context, { frames }] = ready[0]!
  transactions.delete(context)
  return { scopes: [], frames }
}
