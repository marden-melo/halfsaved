// The same small app written with each client. `run` gets a function that starts a transaction and
// passes `tx`, and `add(where, table, value)`, which writes with the transaction or with the outside.
import { setTimeout as sleep } from 'node:timers/promises'

const connectionString = process.env.DATABASE_URL
const max = 4

const clients = {
  async pg() {
    const { default: pg } = await import('pg')
    const pool = new pg.Pool({ connectionString, max })
    return {
      outside: pool,
      add: (db, table, value) => db.query(`insert into ${table}(value) values ($1)`, [value]),
      async transaction(action) {
        const client = await pool.connect()
        try {
          await client.query('begin')
          const result = await action(client)
          await client.query('commit')
          return result
        } catch (error) {
          await client.query('rollback')
          throw error
        } finally {
          client.release()
        }
      },
      end: () => pool.end(),
    }
  },
  postgres: () => clients.postgres3('postgres'),
  async postgres3(name = 'postgres3') {
    const { default: postgres } = await import(name)
    const sql = postgres(connectionString, { max, onnotice() {} })
    return {
      outside: sql,
      add: (db, table, value) => db`insert into ${db(table)}(value) values (${value})`,
      transaction: (action) => sql.begin(action),
      end: () => sql.end(),
    }
  },
  async drizzle() {
    const { drizzle } = await import('drizzle-orm/node-postgres')
    const { pgTable, text } = await import('drizzle-orm/pg-core')
    const { default: pg } = await import('pg')
    const pool = new pg.Pool({ connectionString, max })
    const db = drizzle(pool)
    const tables = {
      orders: pgTable('orders', { value: text() }),
      audit: pgTable('audit', { value: text() }),
    }
    return {
      outside: db,
      add: (db, table, value) => db.insert(tables[table]).values({ value }),
      transaction: (action) => db.transaction(action),
      end: () => pool.end(),
    }
  },
  async 'drizzle-postgres'() {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const { sql } = await import('drizzle-orm')
    const { default: postgres } = await import('postgres')
    const client = postgres(connectionString, { max, onnotice() {} })
    const db = drizzle(client)
    return {
      outside: db,
      add: (db, table, value) =>
        db.execute(sql`insert into ${sql.identifier(table)}(value) values (${value})`),
      transaction: (action) => db.transaction(action),
      end: () => client.end(),
    }
  },
  async kysely() {
    const { Kysely, PostgresDialect } = await import('kysely')
    const { default: pg } = await import('pg')
    const db = new Kysely({
      dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString, max }) }),
    })
    return {
      outside: db,
      add: (db, table, value) => db.insertInto(table).values({ value }).execute(),
      transaction: (action) => db.transaction().execute(action),
      end: () => db.destroy(),
    }
  },
  async knex() {
    const { default: knex } = await import('knex')
    const db = knex({ client: 'pg', connection: connectionString, pool: { min: 0, max } })
    return {
      outside: db,
      add: (db, table, value) => db(table).insert({ value }),
      transaction: (action) => db.transaction(action),
      end: () => db.destroy(),
    }
  },
  async typeorm() {
    await import('reflect-metadata')
    const { DataSource, EntitySchema } = await import('typeorm')
    const columns = {
      id: { type: Number, primary: true, generated: true },
      value: { type: String },
    }
    const source = new DataSource({
      type: 'postgres',
      url: connectionString,
      poolSize: max,
      entities: ['orders', 'audit'].map((name) => new EntitySchema({ name, columns })),
    })
    await source.initialize()
    return {
      outside: source.manager,
      add: (db, table, value) => db.insert(table, { value }),
      transaction: (action) => source.transaction(action),
      end: () => source.destroy(),
    }
  },
  async sequelize() {
    const { Sequelize, DataTypes } = await import('sequelize')
    const db = new Sequelize(connectionString, { logging: false, pool: { max } })
    const options = { timestamps: false, freezeTableName: true }
    for (const name of ['orders', 'audit']) db.define(name, { value: DataTypes.TEXT }, options)
    return {
      outside: undefined,
      add: (transaction, table, value) => db.model(table).create({ value }, { transaction }),
      transaction: (action) => db.transaction(action),
      end: () => db.close(),
    }
  },
  async prisma() {
    const { PrismaPg } = await import('@prisma/adapter-pg')
    const { PrismaClient } = await import('@prisma/client')
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max }) })
    return {
      outside: prisma,
      add: (db, table, value) => db[table].create({ data: { value } }),
      transaction: (action) => prisma.$transaction(action, { maxWait: 20_000, timeout: 20_000 }),
      end: () => prisma.$disconnect(),
    }
  },
}

const [name, scenario] = process.argv.slice(2)
const { outside, add, transaction, end } = await clients[name]()

/** What people forget: a function of another part of the app, which doesn't know of the transaction. */
async function audit(value) {
  await sleep(1)
  await add(outside, 'audit', value)
}

const scenarios = {
  async outside() {
    await transaction(async (tx) => {
      await add(tx, 'orders', 'a')
      await audit('a')
      throw new Error('undo')
    }).catch(ignoreUndo)
    await transaction(async (tx) => {
      await audit('before the first statement')
      await add(tx, 'orders', 'b')
    })
  },
  async inside() {
    await transaction(async (tx) => {
      await add(tx, 'orders', 'a')
      await sleep(5)
      await Promise.all([add(tx, 'audit', 'b'), add(tx, 'audit', 'c')])
    })
    await audit('after')
  },
  /** Other requests, at the same time, which have nothing to do with the transaction. */
  async busy() {
    const requests = []
    for (let i = 0; i < 40; i++) {
      requests.push(
        transaction(async (tx) => {
          await add(tx, 'orders', `${i}`)
          await sleep(i % 7)
          await add(tx, 'audit', `${i}`)
        }),
        audit(`alone ${i}`),
        sleep(i).then(() => audit(`later ${i}`)),
      )
      if (i % 5 === 0) await requests.at(-2)
    }
    await Promise.all(requests)
  },
  /** Some of the transactions of a busy app forget one, and only those can be accused. */
  async mixed() {
    const line = Array.from({ length: 40 }, (_, i) => i)
    const worker = async () => {
      for (let i = line.shift(); i !== undefined; i = line.shift()) {
        await transaction(async (tx) => {
          await add(tx, 'orders', `${i}`)
          if (i % 4 === 0) await audit(`forgotten ${i}`)
          await add(tx, 'audit', `${i}`)
        })
        await audit(`after ${i}`)
      }
    }
    // The pool has one more, for what is outside.
    await Promise.all([worker(), worker(), worker()])
  },
  /** All the connections are in transactions, and each one waits for one more. */
  async stuck() {
    let started = 0
    await Promise.all(
      Array.from({ length: max }, () =>
        transaction(async (tx) => {
          await add(tx, 'orders', 'a')
          if (++started === max) setTimeout(() => process.exit(0), 2500)
          while (started < max) await sleep(5)
          await audit('never')
        }),
      ),
    )
  },
}

function ignoreUndo(error) {
  if (error.message !== 'undo') throw error
}

await scenarios[scenario]()
await end()
