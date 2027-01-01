// PROTOTYPE — throwaway (branch prototype/contract-flow). The nudge as ten parts, and what happens when a tap runs through them
// the way you connected them. The parts and what goes wrong are read off the trial's real code (server/services/nudge.service.ts).
export type PartId = 'button' | 'route' | 'service' | 'access' | 'lock' | 'facts' | 'rules' | 'bell' | 'push' | 'email'
export interface Part { id: PartId; name: string; does: string; file: string; icon: string; start: [number, number]; tidy: [number, number] }
/** Places are shares of the board: `start` is a loose spread that gives nothing away, `tidy` is how Claude's wiring is laid out. */
export const PARTS: Part[] = [
  { id: 'button', name: 'Nudge button', does: 'Someone taps it', file: 'useNudgeMember.ts', icon: 'i-lucide-pointer', start: [0.02, 0.42], tidy: [0, 0.25] },
  { id: 'route', name: 'Route', does: 'Lets the phone in, knows who it is', file: 'nudge.post.ts', icon: 'i-lucide-door-open', start: [0.7, 0.05], tidy: [0, 0.75] },
  { id: 'service', name: 'Nudge service', does: 'In charge of sending a nudge', file: 'nudge.service.ts', icon: 'i-lucide-waypoints', start: [0.68, 0.62], tidy: [0.42, 0.5] },
  { id: 'access', name: 'Group access', does: 'Is the sender in this group?', file: 'group-access.ts', icon: 'i-lucide-shield', start: [0.34, 0.02], tidy: [1, 0] },
  { id: 'lock', name: 'Lock', does: 'One nudge per person at a time', file: 'nudge.service.ts · send', icon: 'i-lucide-lock', start: [0.3, 0.95], tidy: [1, 1 / 6] },
  { id: 'facts', name: 'Fact finder', does: 'Posted today? Nudged already?', file: 'nudge.service.ts · factsOf', icon: 'i-lucide-search', start: [0.98, 0.33], tidy: [1, 2 / 6] },
  { id: 'rules', name: 'Nudge rules', does: 'Allowed? Loud or quiet?', file: 'shared/nudge.ts', icon: 'i-lucide-scale', start: [0.02, 0.04], tidy: [1, 3 / 6] },
  { id: 'bell', name: 'Bell', does: 'Saves the nudge', file: 'notification.service.ts', icon: 'i-lucide-bell', start: [0.16, 0.8], tidy: [1, 4 / 6] },
  { id: 'push', name: 'Push', does: 'Buzzes the phone', file: 'guarded-push.service.ts', icon: 'i-lucide-smartphone', start: [0.33, 0.5], tidy: [1, 5 / 6] },
  { id: 'email', name: 'Email', does: 'Sends the email', file: 'guarded-email.service.ts', icon: 'i-lucide-mail', start: [0.98, 0.92], tidy: [1, 1] },
]
export interface Wire { from: PartId; to: PartId }
export const CLAUDES: Wire[] = [
  { from: 'button', to: 'route' }, { from: 'route', to: 'service' },
  ...(['access', 'lock', 'facts', 'rules', 'bell', 'push', 'email'] as const).map((to) => ({ from: 'service' as const, to })),
]

/** What you start from: the way in is wired, and nothing happens after it yet. */
export const STARTED = CLAUDES.slice(0, 2)
export const STORIES = [
  { id: 'plain', title: 'Tom nudges Joseph', senders: ['Tom'], to: 'Joseph' },
  { id: 'posted', title: 'Tom nudges Maya, who posted today', senders: ['Tom'], to: 'Maya' },
  { id: 'outsider', title: 'Ravi is not in the group, and nudges Joseph', senders: ['Ravi'], to: 'Joseph' },
  { id: 'unsaved', title: 'The database fails during the save', senders: ['Tom'], to: 'Joseph' },
  { id: 'four', title: 'Four friends nudge Joseph in the same second', senders: ['Tom', 'Priya', 'Lena', 'Sam'], to: 'Joseph' },
] as const
export type Story = (typeof STORIES)[number]
export interface Got { push: string[]; email: string[]; bell: string[] }
export interface Hop { at: PartId; from: PartId | null; says: string; bad: boolean; got: Got }
export interface Run { hops: Hop[]; told: string; got: Got; ok: boolean; why: string }

/** One tap, along the wires: a part does its work, then calls the ones it points at, in order. */
export function runWiring(wires: Wire[], story: Story): Run {
  const got: Got = { push: [], email: [], bell: [] }
  const hops: Hop[] = []
  const seen = new Set<PartId>()
  const all = [...story.senders]
  let locked = false
  let facts = false
  let safe = false
  let judged = false
  let told = ''
  const stop = (says: string, tell: string) => { told = tell; return { says, stop: true } }
  const act = (id: PartId, from: PartId | null): { says: string; stop?: boolean } => {
    if (from === 'button' && id !== 'route') return stop('A phone only gets in through a route', 'Something went wrong')
    switch (id) {
      case 'button': return { says: all.length > 1 ? 'Four taps' : 'Tapped' }
      case 'route': return { says: all.length > 1 ? 'Four people, all signed in' : `This is ${all[0]}` }
      case 'service': return { says: 'On it' }
      case 'access': return story.id === 'outsider' ? stop('Ravi is not in this group', 'Not found') : { says: 'In the group' }
      case 'lock': locked = true; return { says: all.length > 1 ? 'One after the other, please' : 'Nobody else is nudging now' }
      case 'facts': facts = true; safe = locked; return { says: story.id === 'posted' ? 'Maya posted this morning' : all.length > 1 ? (safe ? 'Nudges today: 0, 1, 2, 3' : 'Nudges today: 0, 0, 0, 0') : 'No post yet, no nudge yet' }
      case 'rules':
        if (!facts) return stop('I have no facts to judge by', 'Something went wrong')
        if (story.id === 'posted') return stop('Not allowed', 'Maya already posted today')
        judged = true
        return { says: all.length > 1 ? (safe ? 'Three loud, one quiet' : 'All four loud') : 'Allowed, and loud' }
      case 'bell':
        if (!facts) return stop(`I don't know what day it is for ${story.to}`, 'Something went wrong')
        if (story.id === 'unsaved') return stop('The save failed', 'Your nudge did not go out')
        got.bell = all
        return { says: 'Saved' }
      case 'push': got.push = judged && safe ? all.slice(0, 3) : all; return { says: 'Buzz' }
      case 'email': got.email = judged && safe ? all.slice(0, 3) : all; return { says: 'Sent' }
    }
  }
  const visit = (id: PartId, from: PartId | null): boolean => {
    if (seen.has(id)) return true
    seen.add(id)
    const r = act(id, from)
    hops.push({ at: id, from, says: r.says, bad: !!r.stop, got: { ...got } })
    return !r.stop && wires.filter((w) => w.from === id).every((w) => visit(w.to, id))
  }
  const through = visit('button', null)
  if (through) told = seen.has('route') ? 'Nudge sent' : ''
  const why = wrong(story, got, told, seen)
  return { hops, told, got, ok: !why, why }
}

/** What is wrong with how it ended, as the people in it would notice; '' when it ended as you settled it. */
function wrong(story: Story, got: Got, told: string, seen: Set<PartId>): string {
  const any = got.push.length + got.email.length + got.bell.length > 0
  if (!told) return 'The tap went nowhere.'
  switch (story.id) {
    case 'plain':
      if (told !== 'Nudge sent') return 'Joseph got nothing. Tom only sees an error.'
      if (!got.bell.length) return any ? 'Nothing was saved. Tomorrow nobody knows Tom nudged Joseph today.' : 'Tom reads “Nudge sent”, and Joseph got nothing.'
      if (!got.push.length || !got.email.length) return `Joseph got no ${got.push.length ? 'email' : got.email.length ? 'push' : 'push and no email'}.`
      return seen.has('rules') ? '' : 'It arrived, but nothing checked if Tom may.'
    case 'posted': return any ? 'Maya already posted, and still got a nudge.' : told === 'Maya already posted today' ? '' : 'Maya is left in peace, but Tom is not told why.'
    case 'outsider': return any ? 'A stranger just nudged Joseph.' : told === 'Not found' ? '' : 'Nothing stopped Ravi at the door.'
    case 'unsaved': return got.push.length || got.email.length ? `Joseph ${got.push.length ? 'felt a buzz' : 'got an email'} for a nudge that does not exist.` : told === 'Your nudge did not go out' ? '' : 'Nothing even tried to save it.'
    case 'four':
      if (got.bell.length < 4) return 'Not all four nudges are under the bell.'
      if (got.email.length > 3 || got.push.length > 3) return 'Joseph got four loud nudges. You settled on three a day.'
      return got.email.length === 3 && got.push.length === 3 ? '' : 'Three should be loud, by push and by email.'
  }
}

/** It works, and Claude would still change these. */
export function remarks(wires: Wire[]): string[] {
  const from = (id: PartId) => wires.filter((w) => w.from === id).map((w) => PARTS.find((p) => p.id === w.to)!.name)
  const out: string[] = []
  const list = (x: string[]) => x.map((n) => n.toLowerCase()).join(' and ')
  if (!from('service').length) out.push('Nobody is in charge: the nudge service does nothing.')
  else if (from('route').some((n) => n !== 'Nudge service')) out.push('Your route does some of the work. The next route would have to repeat it.')
  if (from('rules').length) out.push(`Your rules call the ${list(from('rules'))}. Then you can’t test a rule on its own.`)
  if (from('bell').length) out.push(`Your bell calls the ${list(from('bell'))}. Every other notice uses the bell too.`)
  for (const id of ['access', 'lock', 'facts', 'push', 'email'] as const) if (from(id).length) out.push(`${PARTS.find((p) => p.id === id)!.name} now has to know about the ${list(from(id))}.`)
  return out
}
