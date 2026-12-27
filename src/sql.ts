import type { Statement } from './evidence.ts'

/** Comments and texts can have any word in them. */
const NOISE = /--[^\n]*|\/\*[^]*?\*\/|(\$\w*\$)[^]*?\1|\b[eE]'(?:\\[^]|''|[^'\\])*'|'(?:''|[^'])*'/g

const WRITES =
  /^(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|CALL|COPY|DO|GRANT|REVOKE|REFRESH|REINDEX|COMMENT)$/
const READS = /^(?:SELECT|TABLE|WITH)$/

const NAME = String.raw`((?:"(?:[^"]|"")+"|[\w$]+)(?:\s*\.\s*(?:"(?:[^"]|"")+"|[\w$]+))*)`
const TARGET: Record<string, RegExp> = {
  INSERT: new RegExp(String.raw`\bINSERT\s+INTO\s+${NAME}`, 'i'),
  UPDATE: new RegExp(String.raw`\bUPDATE\s+(?:ONLY\s+)?${NAME}`, 'i'),
  DELETE: new RegExp(String.raw`\bDELETE\s+FROM\s+(?:ONLY\s+)?${NAME}`, 'i'),
  MERGE: new RegExp(String.raw`\bMERGE\s+INTO\s+(?:ONLY\s+)?${NAME}`, 'i'),
  TRUNCATE: new RegExp(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?${NAME}`, 'i'),
  COPY: new RegExp(String.raw`\bCOPY\s+${NAME}`, 'i'),
}
const FROM = new RegExp(String.raw`\bFROM\s+(?:ONLY\s+)?${NAME}(?![\w$".]|\s*[(.])`, 'gi')

/** The catalog of the database, which drivers read by themselves to learn about types. */
const CATALOG = /^(?:pg_catalog\.|information_schema\.|pg_)/i

/**
 * What a statement does, or undefined when it has nothing to do with the data of the app, such as
 * `SET` or `SELECT 1`.
 */
export function readStatement(sql: string): Statement | undefined {
  const text = sql.replace(NOISE, ' ')
  const verb = /^[\s(;]*([a-z]+)/i.exec(text)?.[1]?.toUpperCase() ?? ''
  if (WRITES.test(verb)) {
    if (verb === 'COPY' && !/\bFROM\s+(?:STDIN|PROGRAM)\b/i.test(text)) {
      return reading('COPY', nameIn(text, TARGET.COPY!))
    }
    return { verb, table: TARGET[verb] ? nameIn(text, TARGET[verb]) : null, kind: 'write' }
  }
  if (!READS.test(verb)) return undefined
  if (verb === 'WITH') {
    // The part that writes can be anywhere. FOR UPDATE only locks, and ON CONFLICT DO UPDATE
    // belongs to an INSERT, which comes first.
    const [, inside] = /[()\s](INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\s/i.exec(text) ?? []
    const written =
      inside?.split(/\s/)[0]!.toUpperCase() ??
      (/(?<!\bFOR(?:\s+NO\s+KEY)?)[()\s]+UPDATE\s+(?!OF\b|NOWAIT\b|SKIP\b)[\w"]/i.test(text)
        ? 'UPDATE'
        : undefined)
    if (written) return { verb: written, table: nameIn(text, TARGET[written]!), kind: 'write' }
  }
  const locks = /\bFOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|KEY\s+SHARE|SHARE)\b/i.test(text)
  const own = new Set(
    [
      ...text.matchAll(
        /(?:\bWITH(?:\s+RECURSIVE)?|,)\s*"?([\w$]+)"?[^(),]*?(?:\([^()]*\)\s*)?AS\b/gi,
      ),
    ].map(([, name]) => name!),
  )
  const table = [...text.matchAll(FROM)]
    .map(([, name]) => clean(name!))
    .find((name) => !CATALOG.test(name) && !own.has(name))
  return table === undefined ? undefined : reading(locks ? 'SELECT FOR UPDATE' : 'SELECT', table)
}

const reading = (verb: string, table: string | null): Statement => ({ verb, table, kind: 'read' })

function nameIn(text: string, pattern: RegExp): string | null {
  const [, name] = pattern.exec(text) ?? []
  return name === undefined ? null : clean(name)
}

const clean = (name: string) =>
  name
    .replace(/\s*\.\s*/g, '.')
    .replaceAll('"', '')
    .replace(/^public\./, '')

/** Whether the app asks to save the transaction. */
export const isCommit = (sql: string) => /^\s*(?:COMMIT|END)\b/i.test(sql.replace(NOISE, ' '))

/** What a library says about the transaction itself, before the app uses it. */
export const isSetup = (sql: string) => /^\s*(?:BEGIN|START|SET|SAVEPOINT|SHOW)\b/i.test(sql)
