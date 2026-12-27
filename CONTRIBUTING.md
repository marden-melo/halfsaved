# Contributing

Thanks for helping. Issues and pull requests are welcome in English or Portuguese.

- Did halfsaved accuse a query that is in its transaction, or miss one that is not? Open an issue with the smallest code that shows it. That is the most useful report for this project.
- For a small fix, open the pull request directly. For a new option or a change in behavior, open an issue first.

## Set up

You need Node.js 22.18 or newer and [pnpm](https://pnpm.io/installation). You don't need PostgreSQL: the tests download one and start it on a free port.

```sh
git clone https://github.com/YOUR-NAME/halfsaved
cd halfsaved
pnpm install
pnpm run check
```

`pnpm run check` runs the types, the lint and the tests, the same as CI. To run one file: `node test/run.ts test/sql.test.ts`. With `DATABASE_URL`, the tests use that database and **replace its tables `orders` and `audit`**.

## Where things are

| File                  | What it does                                                             |
| --------------------- | ------------------------------------------------------------------------ |
| `src/preload.cts`     | What `NODE_OPTIONS` loads in each process. Starts the watching           |
| `src/watch.ts`        | Sees what goes through the sockets and the pool of `pg`, and saves notes |
| `src/flow.ts`         | Knows which transactions the running code is inside of                   |
| `src/connection.ts`   | Follows the statements and the transaction of one connection             |
| `src/protocol.ts`     | Reads the messages of the PostgreSQL protocol                            |
| `src/sql.ts`          | Finds what a statement does, and to which table                          |
| `src/asked.ts`        | Who asked for each query in version 4 of `postgres`                      |
| `src/frames.ts`       | Finds the line of the app, with `places.ts` and `source-maps.ts`         |
| `src/evidence.ts`     | What the app writes and the command line reads                           |
| `src/cli.ts`          | The command line                                                         |
| `src/run.ts`          | Runs your command and passes signals and the exit code along             |
| `src/escapes.ts`      | Finds the processes that start without the preload                       |
| `src/node-options.ts` | Adds the preload to `NODE_OPTIONS`                                       |
| `src/notes.ts`        | The temporary folder with what each process wrote                        |
| `src/report.ts`       | Puts together what was found                                             |
| `src/format.ts`       | The text it prints                                                       |

## Rules that keep it trustworthy

- **The app must not notice.** An error of ours never reaches the app.
- **No accusation without proof.** A query is only accused when it started because of the answer to `BEGIN`. When it can't be known who asked for it, it is left out.
- **Every client counts.** `test/clients.mjs` has the same app written with each one. A new client goes there and has to pass all the scenarios.
- **No secrets.** Values, rows and the text of queries are never written.
- halfsaved has no runtime dependencies and should stay that way.

## Pull requests

- One change per pull request.
- Fixing a bug? Add a test that fails without your fix.
