import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })

export async function transaction(action) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await action(client)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

/** It uses the pool, and so it can't be a part of the transaction of who calls it. */
export async function addPoints(customer, points) {
  await pool.query('insert into shop_points(customer, points) values ($1, $2)', [customer, points])
}

export const prepare = () =>
  pool.query(`
    drop table if exists shop_orders, shop_points, shop_coupons;
    create table shop_orders (customer text);
    create table shop_points (customer text, points int);
    create table shop_coupons (code text primary key);
  `)

export const close = () => pool.end()
