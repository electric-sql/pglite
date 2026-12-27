import { expectTypeOf, test } from 'vitest'
import type { DescribeQueryResult, PGliteInterface } from '../src/interface.js'

declare const pg: PGliteInterface

test('describeQuery accepts optional parameter types', () => {
  expectTypeOf(pg.describeQuery('SELECT 1')).toEqualTypeOf<
    Promise<DescribeQueryResult>
  >()
  expectTypeOf(
    pg.describeQuery('SELECT $1', { paramTypes: [23] }),
  ).toEqualTypeOf<Promise<DescribeQueryResult>>()
})
