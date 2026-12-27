# halfsaved

Run your Node.js app and see what it saved outside of its PostgreSQL transactions.

[![CI](https://github.com/marden-melo/halfsaved/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/halfsaved/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/halfsaved)](https://www.npmjs.com/package/halfsaved)

[Português](https://github.com/marden-melo/halfsaved/blob/main/README.pt-BR.md)

```ts
await prisma.$transaction(async (tx) => {
  await tx.order.create({ data: order })
  await addPoints(customer) // uses prisma, and not tx
  await charge(card) // fails
})
```

The order is undone and the points stay. One function that doesn't get `tx` is enough, the types don't complain, and the tests pass, because the mistake only shows when something fails. It happens to careful people too: [Cal.com had one](https://github.com/calcom/cal.diy/issues/30085).

halfsaved runs your app or your tests and shows each one, with the line:

```sh
npx halfsaved -- npm test
```

This is [a small shop](https://github.com/marden-melo/halfsaved/blob/main/examples/shop.js) that sells to three people:

```
$ npx halfsaved -- node examples/shop.js
Not sold: the card was refused
Thank you, bia!
Thank you, caio!

halfsaved  Node.js 22.24.0, 3 transactions

Written outside of the transaction
  transaction at examples/database.js:8, called from examples/shop.js:8
    INSERT shop_points  examples/database.js:21, called from examples/shop.js:10  stayed after the transaction was undone

The commit saved nothing
  transaction at examples/database.js:8, called from examples/shop.js:17
    error 23505  examples/shop.js:19, called from examples/database.js:9
```

The output is real. The first customer has points for an order that doesn't exist. The third one was thanked, and there is no order.

Nothing changes in your code, and it works with what you already use: Prisma 7, Drizzle, Kysely, Knex, TypeORM, Sequelize, `pg` and `postgres`.

## What it finds

**Written outside of the transaction.** A write that ran because of the code inside a transaction, in another connection. It is saved at once, and stays if the transaction is undone. When that happened during the run, the line says so. It can also be the library: in Prisma 7.10, [`tx.$transaction([...])`](https://github.com/prisma/orm/issues/30755) runs outside of `tx`, and halfsaved shows it.

**The commit saved nothing.** After any error, PostgreSQL refuses the rest of the transaction. If your code ignores the error and commits, PostgreSQL answers `ROLLBACK`, and `pg` doesn't treat that as an error. halfsaved shows the first error, which is the one to fix. The codes are [in the PostgreSQL manual](https://www.postgresql.org/docs/current/errcodes-appendix.html).

**Never answered.** What is outside can wait forever for its own transaction: for a row that the transaction has locked, or for a connection when all of the pool are in transactions. The app just stops, with no error. This is that case with Prisma and a pool of 4:

```
Never answered, in the middle of a transaction
  transaction at clients.mjs:204
    a second connection  clients.mjs:145, called from clients.mjs:209  4 times
```

**Read outside of the transaction.** A read that doesn't see what the transaction has just written. It is often on purpose, so it is shown and doesn't fail, unless you add `--strict`.

## Fix it

Pass the transaction to who needs it:

```ts
async function addPoints(customer: string, db: Prisma.TransactionClient = prisma) {
  await db.points.create({ data: { customer, points: 10 } })
}
```

Or move the call to after the commit, if it doesn't have to be undone.

Some writes are outside on purpose, such as an audit that has to stay after an error. Accept them by table or by file:

```sh
npx halfsaved --allow audit_log --allow src/jobs/queue.ts -- npm test
```

## Keep it fixed

halfsaved exits with 1 when it finds a problem, so it can run your tests in CI in place of the usual command.

| Option           |                                                                          |
| ---------------- | ------------------------------------------------------------------------ |
| `--allow <name>` | A table, or a file of the app, that may be used outside. Can be repeated |
| `--strict`       | Also fail for what is only read outside                                  |
| `--json`         | Print the report as JSON. What your command prints then goes to stderr   |

| Exit code | Meaning                                                             |
| --------- | ------------------------------------------------------------------- |
| `0`       | No problem was found                                                |
| `1`       | There is a problem                                                  |
| `2`       | It saw no connection to PostgreSQL, or could not watch some process |

If your command fails, its own exit code is kept.

## How it knows

It reads what goes through the connections to PostgreSQL, so it sees what the database really received, whatever the library. And it follows each promise from the answer to `BEGIN` on. A query is accused only if it started because of that answer, while the transaction was open, in another connection.

So another request that writes at the same time is not accused, nor is a `Promise.all` with a transaction and something else beside it. The tests run 40 transactions at once with each library, together with 80 other writes, and expect silence. Then 10 of 40 forget the transaction, and it has to find those 10 and no other ([`postgres` 3 is an exception](#limits)).

A lint rule reads the code instead. Biome has [one for Drizzle](https://github.com/biomejs/biome/pull/12947), which finds `db` written inside the callback, before anything runs. halfsaved also finds it inside the functions that the callback calls, in other files and in libraries, as long as the code runs. They go well together.

## Tested with

| Library                   | Version         |
| ------------------------- | --------------- |
| `pg`                      | 8.23            |
| `postgres`                | 4.4 and 3.4     |
| Prisma, with `adapter-pg` | 7.10            |
| Drizzle                   | 0.45, with both |
| Kysely                    | 0.29            |
| Knex                      | 3.3             |
| TypeORM                   | 1.1             |
| Sequelize                 | 6.37            |

Also with Next.js 16.5 (`next dev` and `next start`), Vitest 5.1, Jest 30.5 and tsx, with and without TLS, on Linux with Node.js 22.18, 24 and 26.

## Limits

- **It only sees the code that runs.** A path without a test is not in the report.
- **Only PostgreSQL, and only connections made by Node.js.** Prisma without a driver adapter connects through a program of its own, and drivers such as Neon's use HTTP or WebSocket. If there was no connection to see, it says so and exits with 2.
- **With `postgres` 3 it can miss some** when all the connections are busy: it can then send the queries of many requests together, and nobody knows who asked for each one. That is left out instead of guessed.
- **A connection that never comes** is only seen in the pool of `pg`, which Prisma, Drizzle, Kysely and TypeORM use. Knex, Sequelize and `postgres` have their own.
- **It names one table for each statement**, and a function called with `SELECT` may write without it knowing.
- **A process is not watched** if a script replaces `NODE_OPTIONS` or if it starts with an environment without it. The report lists them under `Not watched`.
- **It makes the app slower**, so use it in development and in tests. On a local database, a transaction with 5 queries went from 0.4 to 1 ms.

The report has tables, lines and error codes. Values, rows and the text of the queries are never written, and nothing is sent anywhere.

It needs Node.js 22.18 or newer and has no dependencies.

## Contributing

[CONTRIBUTING.md](https://github.com/marden-melo/halfsaved/blob/main/CONTRIBUTING.md) shows where things are. If halfsaved accuses a query that is in its transaction, please open an issue: that is the bug that matters most here.

## Support

halfsaved is free and will stay free. If it helped you, you can [support it on GitHub Sponsors](https://github.com/sponsors/marden-melo), from any country, or [through Mercado Pago](https://link.mercadopago.com.br/hangup) if you are in Brazil.

## License

[MIT](https://github.com/marden-melo/halfsaved/blob/main/LICENSE)
