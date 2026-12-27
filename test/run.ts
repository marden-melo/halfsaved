// Starts a PostgreSQL of its own and runs the tests with it. With DATABASE_URL, uses that one, and
// replaces its tables `orders` and `audit`.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import EmbeddedPostgres from 'embedded-postgres'

const node = (...args: string[]) =>
  spawnSync(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url },
  }).status ?? 1

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

let url = process.env.DATABASE_URL
let database: EmbeddedPostgres | undefined
let folder: string | undefined
let code: number
try {
  if (!url) {
    folder = mkdtempSync(join(tmpdir(), 'halfsaved-db-'))
    // The user that PostgreSQL gets below has to pass through it.
    chmodSync(folder, 0o755)
    const port = await freePort()
    database = new EmbeddedPostgres({
      databaseDir: join(folder, 'data'),
      port,
      persistent: false,
      // PostgreSQL refuses to run as root, as in some containers.
      createPostgresUser: process.getuid?.() === 0,
      onLog() {},
    })
    await database.initialise()
    await database.start()
    url = `postgres://postgres:password@127.0.0.1:${port}/postgres`
  }
  const prisma = 'node_modules/prisma/build/index.js'
  const files = process.argv.length > 2 ? process.argv.slice(2) : ['test/*.test.ts']
  code =
    node(prisma, 'generate', '--schema', 'test/schema.prisma', '--no-hints') ||
    node('test/tables.mjs') ||
    node('--test', '--test-timeout=120000', ...files)
} finally {
  await database?.stop()
  if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
}
process.exitCode = code
