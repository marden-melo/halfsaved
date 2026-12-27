// @ts-expect-error -- the types are not installed
import pg from 'pg'

interface Unused {
  removed: 'by the compiler, so the lines only match with the source map'
}
export type { Unused }

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

async function log(value: string): Promise<void> {
  await pool.query('insert into audit(value) values ($1)', [value])
}

export async function buy(value: string): Promise<void> {
  const client = await pool.connect()
  await client.query('BEGIN')
  await client.query('insert into orders(value) values ($1)', [value])
  await log(value)
  await client.query('COMMIT')
  client.release()
}
