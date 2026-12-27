import assert from 'node:assert/strict'
import { it } from 'node:test'
import { isCommit, readStatement } from '../src/sql.ts'

const read = (sql: string) => {
  const statement = readStatement(sql)
  return statement && `${statement.kind} ${statement.verb} ${statement.table}`
}

const CASES: Record<string, string | undefined> = {
  'insert into orders values (1)': 'write INSERT orders',
  'INSERT INTO "public"."Order Item" ("a") VALUES ($1)': 'write INSERT Order Item',
  'insert into shop . orders values (1)': 'write INSERT shop.orders',
  'insert into a values (1) on conflict (id) do update set x = 1': 'write INSERT a',
  'update only orders set a = 1': 'write UPDATE orders',
  '/* update x */ delete from orders -- insert into y\n where a = 1': 'write DELETE orders',
  "select 'insert into x', * from orders": 'read SELECT orders',
  "select 'it''s from b' from a": 'read SELECT a',
  'select $tag$ from b $tag$ from a': 'read SELECT a',
  'select * from a join b on true for update': 'read SELECT FOR UPDATE a',
  'with x as (select 1) insert into a select * from x': 'write INSERT a',
  'with x as (update a set b = 1 returning *) select * from x': 'write UPDATE a',
  'with x as (delete from a returning *) select * from x': 'write DELETE a',
  'with x as (select * from a for update skip locked) select * from x': 'read SELECT FOR UPDATE a',
  'with x as (select 1) select * from x': undefined,
  'copy a from stdin': 'write COPY a',
  'copy a to stdout': 'read COPY a',
  'create table a (id int)': 'write CREATE null',
  'select 1': undefined,
  'select now()': undefined,
  'select b.oid from pg_catalog.pg_type a': undefined,
  'select * from generate_series(1, 2)': undefined,
  'SET search_path = a': undefined,
  BEGIN: undefined,
  '': undefined,
}

for (const [sql, expected] of Object.entries(CASES)) {
  it(`reads ${JSON.stringify(sql)}`, () => assert.equal(read(sql), expected))
}

it('knows what asks to commit', () => {
  assert.ok(isCommit(' commit'))
  assert.ok(isCommit('/* a */ END;'))
  assert.ok(!isCommit('ROLLBACK'))
})

it('is fast with a statement made to be slow', () => {
  const start = performance.now()
  readStatement(`with a as (${'(,'.repeat(50_000)}`)
  readStatement(`insert into ${'a.'.repeat(50_000)}`)
  readStatement(`select ${"'".repeat(99_999)}`)
  assert.ok(performance.now() - start < 1000)
})
