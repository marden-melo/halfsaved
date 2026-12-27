import pg from 'pg'

const client = new pg.Client(process.env.DATABASE_URL)
await client.connect()
await client.query(`
  drop table if exists orders, audit;
  create table orders (id serial primary key, value text);
  create table audit (id serial primary key, value text);
`)
await client.end()
