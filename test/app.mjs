// Small apps with only one thing each.
import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import pg from 'pg'
import postgres from 'postgres3'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 })

async function transaction(action) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await action(client)
    return await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

const apps = {
  /** Somebody caught the error, and the transaction goes on as if nothing had happened. */
  async refused() {
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values ($1)', ['SECRET-1'])
      await tx.query('insert into orders(id) values ($1)', ['SECRET-2']).catch(() => {})
    })
  },
  async savepoint() {
    await transaction(async (tx) => {
      await tx.query('SAVEPOINT a')
      await tx.query('select 1/0').catch(() => {})
      await tx.query('ROLLBACK TO SAVEPOINT a')
      await tx.query('insert into orders(value) values (1)')
    })
  },
  /** The first error was undone, so the second is the one that matters. */
  async 'refused after a savepoint'() {
    await transaction(async (tx) => {
      await tx.query('SAVEPOINT a')
      await tx.query('select 1/0').catch(() => {})
      await tx.query('ROLLBACK TO SAVEPOINT a')
      await tx.query('insert into orders(id) values ($1)', ['x']).catch(() => {})
    })
  },
  async read() {
    await transaction(async (tx) => {
      await tx.query("insert into orders(value) values ('SECRET-3')")
      await pool.query("select * from orders where value = 'SECRET-3'")
      await pool.query('select 1')
      await pool.query('select typname from pg_type limit 1')
    })
  },
  async failed() {
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values (1)')
      await pool.query('insert into audit(id) values ($1)', ['SECRET-4']).catch(() => {})
    })
  },
  /** The transaction holds the row, and what runs outside of it waits for that. */
  async locked() {
    const other = await pool.connect()
    const { rows } = await other.query('insert into orders(value) values (0) returning id')
    await transaction(async (tx) => {
      await tx.query('update orders set value = 1 where id = $1', [rows[0].id])
      setTimeout(() => process.exit(0), 1800)
      await other.query('update orders set value = 2 where id = $1', [rows[0].id])
    })
  },
  /** An audit that has its own transaction, in the middle of the other one. */
  async nested() {
    await transaction(async (outer) => {
      await outer.query('insert into orders(value) values (1)')
      await transaction(async (inner) => {
        await inner.query('insert into audit(value) values (1)')
        await outer.query('insert into orders(value) values (2)')
      })
    })
  },
  /** Both are undone, so nothing of the inner one stays. */
  async 'nested and undone'() {
    const undo = () => {
      throw new Error('undo')
    }
    await transaction(async (outer) => {
      await outer.query('insert into orders(value) values (1)')
      await transaction(async (inner) => {
        await inner.query('insert into audit(value) values (1)')
        undo()
      }).catch(() => {})
      undo()
    }).catch(() => {})
  },
  /**
   * A client like the ones of Redis, with one connection for the whole app, which is opened by a
   * transaction. Its answers are for everybody, and don't put them inside of that transaction.
   */
  async 'shared connection'() {
    const server = createServer((socket) => socket.pipe(socket)).listen(0, '127.0.0.1')
    await once(server, 'listening')
    let socket
    const waiting = []
    const ask = () => {
      socket ??= connect(server.address().port, '127.0.0.1').on('data', (data) => {
        for (const answer of waiting.splice(0, data.length)) answer()
      })
      return new Promise((resolve) => {
        waiting.push(resolve)
        socket.write('.')
      })
    }
    let isOpened = false
    const finished = Promise.withResolvers()
    const other = (async () => {
      // It must not be the transaction that wakes it up.
      while (!isOpened) await new Promise((resolve) => setTimeout(resolve, 5))
      await ask()
      await pool.query('insert into audit(value) values (1)')
      finished.resolve()
    })()
    const client = await pool.connect()
    await client.query('BEGIN')
    await ask()
    isOpened = true
    await finished.promise
    await client.query('insert into orders(value) values (1)')
    await client.query('COMMIT')
    client.release()
    await other
    socket.destroy()
    server.close()
  },
  /** Version 3 of `postgres` sends together what two requests asked for at the same time. */
  async 'sent together'() {
    const sql = postgres(process.env.DATABASE_URL, { max: 1 })
    const audit = (value) => sql`insert into audit(value) values (${value})`
    await audit('prepares it')
    let wake
    const other = new Promise((resolve) => (wake = resolve)).then(() => audit('other request'))
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values (1)')
      wake()
      await audit('forgotten')
      await audit('forgotten, and sent alone')
    })
    await other
    await sql.end()
  },
  async named() {
    const audit = { name: 'audit', text: 'insert into audit(value) values ($1)' }
    const other = await pool.connect()
    await other.query({ ...audit, values: ['a'] })
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values (1)')
      await other.query({ ...audit, values: ['b'] })
    })
    await other.query({ ...audit, values: ['c'] })
    other.release()
  },
  async 'after the end'() {
    let later
    let isEnded = false
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values (1)')
      later = (async () => {
        while (!isEnded) await new Promise((resolve) => setTimeout(resolve, 5))
        await pool.query('insert into audit(value) values (1)')
      })()
    })
    isEnded = true
    await later
  },
  async 'not awaited'() {
    // Already open, so that the statement goes before the COMMIT.
    const other = await pool.connect()
    let late
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values (1)')
      late = other.query('insert into audit(value) values (1)')
    })
    await late
    other.release()
  },
  async 'no transaction'() {
    await pool.query('insert into orders(value) values (1)')
  },
  async crash() {
    await transaction(async (tx) => {
      await tx.query('insert into orders(value) values (1)')
      await pool.query('insert into audit(value) values (1)')
      await new Promise((resolve) => setTimeout(resolve, 200))
      process.kill(process.pid, 'SIGKILL')
      await new Promise(() => {})
    })
  },
}

await apps[process.argv[2]]()
await pool.end()
