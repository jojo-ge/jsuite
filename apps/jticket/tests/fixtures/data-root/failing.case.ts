import { it } from 'vitest'
import { expectEmptyRootAndDirtyIt } from './emptyRoot'

it('writes to the root, then fails', () => {
  expectEmptyRootAndDirtyIt()
  throw new Error('fails on purpose')
})
