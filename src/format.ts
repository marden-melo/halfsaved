import type { Escape } from './escapes.ts'
import type { Finding, Problem, Report } from './report.ts'

interface FormatOptions {
  color?: boolean
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export function formatReport(report: Report, { color = false }: FormatOptions = {}): string {
  const paint = painter(color)
  const { node, transactions, findings } = report
  const lines = [
    `${paint.bold('halfsaved')}  Node.js ${node}, ${plural(transactions, 'transaction')}`,
  ]
  const titles: Record<Problem, string> = {
    write: paint.red('Written outside of the transaction'),
    stuck: paint.red('Never answered, in the middle of a transaction'),
    commit: paint.red('The commit saved nothing'),
    read: paint.yellow('Read outside of the transaction'),
  }
  for (const [problem, title] of Object.entries(titles) as [Problem, string][]) {
    const group = findings.filter((finding) => finding.problem === problem)
    if (!group.length) continue
    lines.push('', title)
    for (const transaction of new Set(group.map(startOf))) {
      const own = group.filter((finding) => startOf(finding) === transaction)
      lines.push(`  transaction at ${transaction}`)
      lines.push(...table(own.map((finding) => [...columns(finding), detail(finding)])))
    }
  }
  if (!findings.length && transactions) {
    lines.push('', paint.green('Nothing ran outside of them.'))
  }
  if (!transactions) {
    lines.push('', 'halfsaved only sees the transactions that run, so use the app while it runs.')
  }
  if (report.unwatched.length) lines.push('', formatUnwatched(report.unwatched, { color }))
  return lines.join('\n')
}

export const formatUnwatched = (unwatched: Escape[], { color = false }: FormatOptions = {}) =>
  [
    painter(color).yellow('Not watched, so their queries are not here'),
    ...table(unwatched.map(({ name, reason }) => [name, reason])),
  ].join('\n')

const withCaller = (place: string, from: string | null) =>
  from ? `${place}, called from ${from}` : place

const startOf = ({ transaction, transactionFrom }: Finding) =>
  withCaller(transaction ?? 'a line that was not seen', transactionFrom)

function columns({ problem, verb, table, place, from, error }: Finding): string[] {
  return [
    problem === 'commit'
      ? `error ${error ?? 'unknown'}`
      : verb === 'connect'
        ? 'a second connection'
        : `${verb} ${table ?? ''}`.trim(),
    withCaller(place ?? 'line not seen', from),
  ]
}

function detail({ problem, times, kept, failed }: Finding): string {
  const parts = times > 1 ? [`${times} times`] : []
  if (kept) {
    parts.push(
      times > 1
        ? `${kept} stayed after the transaction was undone`
        : 'stayed after the transaction was undone',
    )
  }
  if (failed && problem !== 'commit') parts.push(times > 1 ? `${failed} failed` : 'failed')
  return parts.join(', ')
}

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)))
  return rows.map((row) =>
    `    ${row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ')}`.trimEnd(),
  )
}

function painter(color: boolean) {
  const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text)
  return { bold: paint(1), red: paint(31), green: paint(32), yellow: paint(33) }
}
