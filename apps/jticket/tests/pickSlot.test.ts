import { describe, expect, it } from 'vitest'
import { pickSlot, type SlotBlock, type SlotCandidate } from '../app/utils/fleetSlots'
import { newGraphRunSlots, pickRunSlot } from '../app/utils/graphSlots'

// Which slot a build's own run takes (pickSlot, app/utils/fleetSlots.ts), and
// that a graph's run (pickRunSlot) reads the slot a build's branch is in the
// same way (TICK-2114). The run around it is tests/slotGate.test.ts; the rest
// of a graph's pick is tests/graphSlots.test.ts.

const ME = 'PROJ-7'
const slot = (value: string, block: SlotBlock = '', holder = ''): SlotCandidate => ({
  env: `slot-${value}`, name: `slot ${value}`, value, state: block === 'reserved' ? 'reserved' : block ? 'held' : 'idle', why: block ? `taken (${block})` : 'idle', heldBy: [], block, dirty: block === 'dirty' ? 2 : 0, holder,
})
const pick = (slots: SlotCandidate[], over: { had?: string; refused?: Array<{ value: string }> } = {}) =>
  pickSlot({ choice: { slots }, build: ME, had: '', refused: [], ...over })?.value ?? null

describe('the slot a build\'s own run takes', () => {
  it('is where its branch still is, else the one it had, else the first to be had', () => {
    expect(pick([slot('1'), slot('2'), slot('3', 'dirty', ME)], { had: '2' })).toBe('3')
    expect(pick([slot('1'), slot('2')], { had: '2' })).toBe('2')
    expect(pick([slot('1', 'claim'), slot('2'), slot('3')])).toBe('2')
    // The one it had is somebody else's by now.
    expect(pick([slot('1'), slot('2', 'claim')], { had: '2' })).toBe('1')
  })

  it('is never one it was refused, its own branch in it or not', () => {
    expect(pick([slot('1'), slot('2')], { had: '2', refused: [{ value: '2' }] })).toBe('1')
    expect(pick([slot('1', '', ME), slot('2')], { refused: [{ value: '1' }] })).toBe('2')
    expect(pick([slot('1')], { refused: [{ value: '1' }] })).toBeNull()
  })

  it('is none when every other is taken: another build\'s changes are not its own', () => {
    expect(pick([slot('1', 'dirty', 'PROJ-9'), slot('2', 'run'), slot('3', 'reserved')])).toBeNull()
  })
})

describe('the slot a build\'s own branch is in', () => {
  /** Whether what stands in a slot counts against the build whose branch it holds. Every kind is here: one added without an answer fails the typecheck. */
  const COUNTS: Record<SlotBlock, boolean> = { '': false, dirty: false, sandboxes: false, run: true, graph: true, claim: true, branch: true, reserved: true }

  it.each(Object.entries(COUNTS) as Array<[SlotBlock, boolean]>)('block "%s" counts the same for a lone run and a graph\'s', (block, counts) => {
    const slots = [slot('1'), slot('2', block, ME)]
    const lone = pick(slots)
    // The run keeps slot 2, which nobody picked by hand: a pick covers more than the rule does.
    const graph = pickRunSlot({ slots: { ...newGraphRunSlots('2'), picked: [] }, build: ME, choice: { slotVar: 'v', slots, proposed: null }, using: [], upstream: '', own: [] })
    expect(lone === '2').toBe(!counts)
    expect(graph.kind === 'take' && graph.value === '2').toBe(!counts)
  })
})
