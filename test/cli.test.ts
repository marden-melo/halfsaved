import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { app, clients, execute, halfsaved, reportOf } from './helpers.ts'

const findingsOf = async (name: string, options?: string[]) => {
  const { report, code } = await reportOf([app, name], options)
  const findings = report.findings.map(({ problem, verb, table, times, kept, failed }) => ({
    what: `${problem} ${verb}${table ? ` ${table}` : ''}`,
    times,
    kept,
    failed,
  }))
  return { findings, code }
}
const once = { times: 1, kept: 0, failed: 0 }

describe('halfsaved', { concurrency: 3 }, () => {
  it('shows the lines of the app', async () => {
    const { stderr, code } = await halfsaved([], [clients, 'pg', 'outside'])
    assert.match(stderr, /^\nhalfsaved {2}Node\.js \S+, 2 transactions\n/)
    assert.match(stderr, /\nWritten outside of the transaction\n {2}transaction at test\/clients/)
    assert.match(
      stderr,
      /\n {4}INSERT audit {2}test\/clients\.mjs:\d+, called from test\/clients\.mjs:\d+ {2}/,
    )
    assert.match(stderr, /:\d+ {2}stayed after the transaction was undone\n {2}transaction at /)
    assert.equal(code, 1)
  })

  it('shows a commit that saved nothing, and the error behind it', async () => {
    const { report, code, stdout } = await reportOf([app, 'refused'])
    assert.equal(report.findings.length, 1)
    const [{ problem, error, place }] = report.findings as [(typeof report.findings)[0]]
    assert.equal(problem, 'commit')
    assert.equal(error, '22P02')
    assert.match(place!, /^test\/app\.mjs:\d+$/)
    assert.equal(code, 1)
    assert.doesNotMatch(stdout, /SECRET/)
  })

  it('knows that a savepoint saves the transaction', async () => {
    assert.deepEqual(await findingsOf('savepoint'), { findings: [], code: 0 })
  })

  it('shows the error that was not undone by a savepoint', async () => {
    const { report } = await reportOf([app, 'refused after a savepoint'])
    assert.deepEqual(
      report.findings.map(({ problem, error }) => [problem, error]),
      [['commit', '22P02']],
    )
  })

  it('does not say that something stayed when its own transaction was undone', async () => {
    assert.deepEqual((await findingsOf('nested and undone')).findings, [
      { what: 'write INSERT audit', times: 1, kept: 0, failed: 1 },
    ])
  })

  it('does not accuse who shares a connection that a transaction opened', async () => {
    assert.deepEqual(await findingsOf('shared connection'), { findings: [], code: 0 })
  })

  it('leaves out what was sent together with the query of somebody else', async () => {
    assert.deepEqual((await findingsOf('sent together')).findings, [
      { what: 'write INSERT audit', ...once },
    ])
  })

  it('shows what is read outside, and fails for it only with --strict', async () => {
    const findings = [{ what: 'read SELECT orders', ...once }]
    assert.deepEqual(await findingsOf('read'), { findings, code: 0 })
    assert.deepEqual(await findingsOf('read', ['--strict']), { findings, code: 1 })
  })

  it('says when the database refused what was outside', async () => {
    assert.deepEqual((await findingsOf('failed')).findings, [
      { what: 'write INSERT audit', times: 1, kept: 0, failed: 1 },
    ])
  })

  it('shows a statement that waits for a lock of its own transaction', async () => {
    assert.deepEqual(await findingsOf('locked'), {
      findings: [{ what: 'stuck UPDATE orders', ...once }],
      code: 1,
    })
  })

  it('accuses the transaction inside of another, and not the use of the outer one', async () => {
    assert.deepEqual((await findingsOf('nested')).findings, [
      { what: 'write INSERT audit', ...once },
    ])
  })

  it('follows each use of a prepared statement', async () => {
    assert.deepEqual((await findingsOf('named')).findings, [
      { what: 'write INSERT audit', ...once },
    ])
  })

  it('does not accuse what runs after the end', async () => {
    assert.deepEqual(await findingsOf('after the end'), { findings: [], code: 0 })
  })

  it('sees what nobody waits for', async () => {
    assert.deepEqual((await findingsOf('not awaited')).findings, [
      { what: 'write INSERT audit', ...once },
    ])
  })

  it('accepts a table or a file with --allow', async () => {
    assert.deepEqual(await findingsOf('nested', ['--allow', 'audit']), { findings: [], code: 0 })
    assert.deepEqual(await findingsOf('nested', ['--allow', './test/app.mjs']), {
      findings: [],
      code: 0,
    })
    assert.equal((await findingsOf('nested', ['--allow', 'orders'])).code, 1)
  })

  it('keeps the report of an app that is killed', async () => {
    const { report, code } = await reportOf([app, 'crash'])
    assert.equal(report.findings.length, 1)
    assert.ok(code! > 1)
  })

  it('never says that all is well when it saw no connection', async () => {
    const { stderr, code } = await halfsaved([], ['-e', '0'])
    assert.match(stderr, /no connection to PostgreSQL was seen/)
    assert.equal(code, 2)
  })

  it('says when there was no transaction', async () => {
    const { stderr, code } = await halfsaved([], [app, 'no transaction'])
    assert.match(stderr, /0 transactions\n\nhalfsaved only sees the transactions that run/)
    assert.equal(code, 0)
  })

  it('names the process that it could not watch, and does not end with 0', async () => {
    const start = `require('child_process').spawnSync(process.execPath, [${JSON.stringify(app)}, 'nested'], { env: { DATABASE_URL: process.env.DATABASE_URL } })`
    const { stderr, code } = await halfsaved([], ['-e', start])
    assert.match(stderr, /Not watched.*\n +\(child process app\.mjs\)/)
    assert.equal(code, 2)
  })

  it('keeps the exit code of the command', async () => {
    assert.equal((await halfsaved([], ['-e', 'process.exit(5)'])).code, 5)
  })

  it('explains a wrong option', async () => {
    const { stderr, code } = await halfsaved(['--nope'], ['-e', '0'])
    assert.match(stderr, /--nope/)
    assert.equal(code, 2)
  })

  it('does not change what the app sees', async () => {
    const program = `
      const { Socket } = require('net')
      const pg = require('pg')
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
      const run = async () => {
        const { rows } = await pool.query('select $1::int as a, $2::text as b', [1, 'x'.repeat(200000)])
        const error = await pool.query('select nothing').catch((error) => error)
        const { write, push, connect } = Socket.prototype
        console.log(rows[0].a, rows[0].b.length, error.code, write.name, write.length, push.length, Error.stackTraceLimit)
        await pool.end()
      }
      run()
    `
    const alone = await execute(['-e', program])
    const watched = await halfsaved([], ['-e', program])
    assert.match(alone.stdout, /^1 200000 42703 /)
    assert.equal(watched.stdout, alone.stdout)
  })
})
