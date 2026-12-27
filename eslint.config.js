import js from '@eslint/js'
import { defineConfig, globalIgnores } from 'eslint/config'
import tseslint from 'typescript-eslint'

export default defineConfig(
  globalIgnores(['dist']),
  js.configs.recommended,
  {
    files: ['**/*.ts', '**/*.cts', '**/*.mts'],
    extends: [tseslint.configs.strict],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    // Apps to be watched, which use the globals of Node.js and Jest.
    files: ['test/*.mjs', 'test/runners/*.cjs', 'examples/*'],
    rules: { 'no-undef': 'off' },
  },
)
