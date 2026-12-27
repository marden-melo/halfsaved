import assert from 'node:assert/strict'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { reportOf } from './helpers.ts'

const folder = fileURLToPath(new URL('runners', import.meta.url))

const RUNNERS: Record<string, [args: string[], transaction: string, place: string]> = {
  'Vitest, in processes': [
    ['node_modules/vitest/vitest.mjs', 'run', '--root', folder, '--pool', 'forks'],
    'shop.ts:17',
    'shop.ts:12',
  ],
  'Vitest, in threads': [
    ['node_modules/vitest/vitest.mjs', 'run', '--root', folder, '--pool', 'threads'],
    'shop.ts:17',
    'shop.ts:12',
  ],
  Jest: [
    ['node_modules/jest/bin/jest.js', '--rootDir', folder, '-c', `${folder}/jest.config.mjs`],
    'jest.spec.cjs:8',
    'jest.spec.cjs:4',
  ],
}

for (const [name, [args, transaction, place]] of Object.entries(RUNNERS)) {
  it(`shows the right lines in ${name}`, async () => {
    const { report, stderr } = await reportOf(args)
    assert.deepEqual(
      report.findings.map((finding) => [finding.verb, finding.transaction, finding.place]),
      [['INSERT', `test/runners/${transaction}`, `test/runners/${place}`]],
      stderr,
    )
  })
}
