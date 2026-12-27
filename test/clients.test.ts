import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { clients, reportOf } from './helpers.ts'

const NAMES = [
  'pg',
  'postgres',
  'postgres3',
  'drizzle',
  'drizzle-postgres',
  'kysely',
  'knex',
  'typeorm',
  'sequelize',
  'prisma',
]
/** Those that use the pool of `pg`, in which the wait for a connection can be seen. */
const WITH_PG_POOL = ['pg', 'drizzle', 'kysely', 'typeorm', 'prisma']

for (const name of NAMES) {
  describe(name, { concurrency: 2 }, () => {
    it('shows what was written outside, and that it stayed after the rollback', async () => {
      const { report, code, stderr } = await reportOf([clients, name, 'outside'])
      assert.equal(report.transactions, 2, stderr)
      assert.deepEqual(
        report.findings.map(({ problem, verb, table }) => [problem, verb, table]),
        report.findings.map(() => ['write', 'INSERT', 'audit']),
      )
      const total = (key: 'times' | 'kept') =>
        report.findings.reduce((sum, finding) => sum + finding[key], 0)
      assert.equal(total('times'), 2)
      assert.equal(total('kept'), 1)
      assert.equal(code, 1)
    })

    it('says nothing when all is inside', async () => {
      const { report, code } = await reportOf([clients, name, 'inside'])
      assert.equal(report.transactions, 1)
      assert.deepEqual(report.findings, [])
      assert.equal(code, 0)
    })

    it('does not accuse what other requests do at the same time', async () => {
      const { report, code } = await reportOf([clients, name, 'busy'])
      assert.equal(report.transactions, 40)
      assert.deepEqual(report.findings, [])
      assert.equal(code, 0)
    })

    it('finds the ones that forget in a busy app, and only them', async () => {
      const { report } = await reportOf([clients, name, 'mixed'])
      const times = report.findings.reduce((sum, finding) => sum + finding.times, 0)
      // This version gives a query to a connection that is busy, and then nobody knows whose it is.
      if (name === 'postgres3') assert.ok(times >= 5 && times <= 10, `${times}`)
      else assert.equal(times, 10)
    })

    if (WITH_PG_POOL.includes(name)) {
      it('shows who waits for a second connection that never comes', async () => {
        const { report, code } = await reportOf([clients, name, 'stuck'])
        assert.deepEqual(
          report.findings.map(({ problem, verb, times }) => [problem, verb, times]),
          [['stuck', 'connect', 4]],
        )
        assert.equal(code, 1)
      })
    }
  })
}
