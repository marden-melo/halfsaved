# Changelog

## 0.1.0

First version.

- Run any Node.js command and see what it wrote to PostgreSQL in the middle of a transaction, outside of it: `halfsaved -- npm test`.
- See the commits that saved nothing, because a statement had failed before and the error was ignored.
- See what never got an answer because the transaction holds the lock or the connection that it waits for.
- Accept a table or a file with `--allow`, and fail also for reads with `--strict`.
