import { afterAll, test } from 'vitest'
import { buy, pool } from './shop.ts'

test('buys', () => buy('a'))
afterAll(() => pool.end())
