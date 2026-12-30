import { it } from 'vitest'
import { expectEmptyRootAndDirtyIt } from './emptyRoot'

it('writes to the root, then never ends', () => {
  expectEmptyRootAndDirtyIt()
  return new Promise(() => {})
}, 60_000)
