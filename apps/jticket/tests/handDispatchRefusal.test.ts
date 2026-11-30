import { describe, expect, it } from 'vitest'
import { handDispatchRefusal } from '../server/utils/autoLoop'

// A project whose run is on owns its AFK tickets, so a hand dispatch of one is
// refused (409). Both doors — a card's herdr button and One session — take
// their text from this one helper, so the refusal reads the same whichever
// button was pressed (TICK-1129).
describe('handDispatchRefusal', () => {
  const project = (auto: Record<string, unknown> | null) => ({ key: 'PROJ-4', auto }) as never

  it('refuses nothing while no run is on', () => {
    expect(handDispatchRefusal(project(null), 'dispatch')).toBeNull()
    expect(handDispatchRefusal(project({ enabled: false, research: { at: 'x' } }), 'batch')).toBeNull()
    expect(handDispatchRefusal(undefined, 'dispatch')).toBeNull()
  })

  it('names the jButton under auto mode', () => {
    expect(handDispatchRefusal(project({ enabled: true }), 'dispatch')).toBe(
      'auto mode is driving this project — turn the jButton off to dispatch AFK tickets by hand',
    )
    expect(handDispatchRefusal(project({ enabled: true }), 'batch')).toBe(
      'auto mode is driving this project — turn the jButton off to batch AFK tickets by hand',
    )
  })

  it('names the research run, with one wording for both doors', () => {
    const run = project({ enabled: true, research: { tickets: [] } })
    const single = handDispatchRefusal(run, 'dispatch')
    const batch = handDispatchRefusal(run, 'batch')
    expect(single).toBe(
      "a research run is on for this project — its tickets are the run's to start, and one filed since waits for the next run (Stop the run to dispatch by hand)",
    )
    expect(batch).toBe(single!.replace('to dispatch by hand', 'to batch by hand'))
  })
})
