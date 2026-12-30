import { describe, expect, it } from 'vitest'
import { importPath } from './fixtures/imports'

// Connecting a slot reads whose slot it is (cutConnect.ts imports
// graphLease.ts), so nothing the slot's writer imports may lead back to the
// connect path: a constant read across that cycle is undefined or not by which
// file loads first, and setting a slot pulls in the code that dispatches
// connect sessions (TICK-2113).

const CONNECT = 'server/utils/cutConnect.ts'

describe('the slot modules import one way', () => {
  it('reads the imports as they are: the connect path imports the slot\'s writer', () => {
    expect(importPath(CONNECT, 'server/utils/graphLease.ts')).toEqual([CONNECT, 'server/utils/graphLease.ts'])
    expect(importPath('server/utils/fleetSlots.ts', CONNECT)).toEqual(['server/utils/fleetSlots.ts', CONNECT])
  })

  it.each(['server/utils/graphLease.ts', 'server/utils/slotReads.ts'])('nothing %s imports leads back to the connect path', (file) => {
    expect(importPath(file, CONNECT)).toBeNull()
  })
})
