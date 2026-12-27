const pg = require('pg')

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const log = (value) => pool.query('insert into audit(value) values ($1)', [value])

test('buys', async () => {
  const client = await pool.connect()
  await client.query('BEGIN')
  await client.query('insert into orders(value) values (1)')
  await log('a')
  await client.query('COMMIT')
  client.release()
})
afterAll(() => pool.end())
