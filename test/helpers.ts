import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import type { Report } from '../src/report.ts'

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url))
export const clients = fileURLToPath(new URL('clients.mjs', import.meta.url))
export const app = fileURLToPath(new URL('app.mjs', import.meta.url))

export async function execute(args: string[], env: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, args, {
    env: {
      ...process.env,
      NODE_OPTIONS: undefined,
      NODE_TEST_CONTEXT: undefined,
      NO_COLOR: '1',
      FORCE_COLOR: undefined,
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, 'exit'),
  ])
  return { stdout, stderr, code: child.exitCode }
}

/** Runs halfsaved with its options and the arguments of Node.js. */
export const halfsaved = (options: string[], node: string[], env?: NodeJS.ProcessEnv) =>
  execute([cli, ...options, '--', process.execPath, ...node], env)

export async function reportOf(node: string[], options: string[] = [], env?: NodeJS.ProcessEnv) {
  const result = await halfsaved(['--json', ...options], node, env)
  assert.match(result.stdout, /^\{/, result.stderr)
  return { ...result, report: JSON.parse(result.stdout) as Report }
}
