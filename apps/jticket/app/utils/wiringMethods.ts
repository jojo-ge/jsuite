// PROTOTYPE — throwaway (branch prototype/contract-flow). The one method behind each card, as pseudo code. Written by hand from the
// trial's real code; what a card calls is not written here but read off your wires, so the method grows as you wire it.
import type { PartId, Wire } from './wiringTrial'

export interface Call { name: string; tip: string; part?: PartId }
export interface Line { deep?: boolean; bits: Array<string | Call> }
const c = (name: string, tip: string): Call => ({ name, tip })
const line = (...bits: Line['bits']): Line => ({ bits })
const under = (...bits: Line['bits']): Line => ({ deep: true, bits })

const METHODS: Record<PartId, { head: string; body: Line[]; end?: Line[] }> = {
  button: { head: 'send()', body: [line('joseph = whoever’s page is open'), line('if there is nobody, stop')], end: [line('if it went out, show “Nudge sent”'), line('else show why not')] },
  route: { head: 'POST nudge(group, joseph)', body: [line('tom = ', c('signed-in user', 'Reads the session that came with the request. Nobody signed in: the request ends here, with a 401.')), line(c('check the address', 'Makes sure the group and the person in the address look like real ids, before anything reads the database.'))] },
  service: { head: 'send(group, joseph, tom)', body: [] },
  access: {
    head: 'requireMember(tom, group)',
    body: [
      line('group = ', c('loadGroup', 'Finds the group by its id. Missing or deleted: “Group not found”.'), '(group)'),
      line('role = ', c('capabilityOf', 'Looks up Tom’s place in the group: member, admin, or none at all.'), '(tom, group)'),
      line('if tom has no role, stop: “You are not a member”'),
    ],
    end: [line('return group')],
  },
  lock: {
    head: 'lock joseph',
    body: [
      line(c('open a transaction', 'Everything until the save counts as one piece: all of it happens, or none of it.')),
      line(c('hold joseph’s row', 'Any other nudge to Joseph waits here until this one is saved. Nudges to other people go on.')),
    ],
  },
  facts: {
    head: 'factsOf(group, joseph, tom)',
    body: [
      line('today = ', c('recipientCalendarDay', 'The date where Joseph lives, not where Tom lives. An unknown time zone counts as UTC.'), '(now, joseph)'),
      line('in group = ', c('filterLiveMembers', 'Keeps only the people who are in the group now. Here it is asked about Joseph alone.'), '(group, joseph)'),
      line('posted = joseph has a post for today in this group'),
      line('left = joseph left the challenge that runs here'),
      line('last = the last day tom nudged joseph in this group'),
      line('count = ', c('receivedToday', 'Counts every nudge Joseph got today, from everyone and every group. In the real code the nudge service asks for this one itself.'), '(joseph, today)'),
    ],
    end: [line('return all of it')],
  },
  rules: {
    head: 'nudgeRefusal(facts)',
    body: [
      line('if tom is joseph, no: yourself'),
      line('if joseph is not in the group, no: not in group'),
      line('if the group is archived, no: archived'),
      line('if joseph left the challenge, no: left'),
      line('if joseph posted today, no: already posted'),
      line('if last is today or later, no: already nudged'),
      line('else yes, by ', c('nudgeChannels', 'Fewer than three nudges today: email, push and bell. From the fourth on: only the bell.'), '(count)'),
    ],
  },
  bell: {
    head: 'notifyNudged(group, joseph, tom, today)',
    body: [line(c('insert a row', 'This row is the nudge: the bell shows it, and tomorrow’s facts count it. The database itself refuses a second one for the same two people, group and day.'), ': tom, joseph, group, today')],
    end: [line('return its id')],
  },
  push: {
    head: 'sendGuardedPush(joseph, message)',
    body: [
      line(c('claimSendSlotUnlessDeleting', 'Writes down “this push is mine” before sending, so a retry can’t buzz twice. Gives nothing to someone who is deleting their account.'), '(joseph, nudge, today)'),
      line('if the slot is taken, stop: already sent'),
      line(c('sendToUsers', 'Hands the message to the push service, for all of Joseph’s devices.'), '(joseph, “Tom nudged you”)'),
      line('if that fails, say so, and never break the nudge'),
    ],
  },
  email: {
    head: 'sendGuardedEmail(joseph, message)',
    body: [
      line('if joseph turned emails off, stop'),
      line(c('buildUnsubscribeHeaders', 'Adds the one-click unsubscribe that Gmail and Outlook show next to the sender.'), '(joseph)'),
      line(c('claimSendSlot', 'Writes down “this email is mine” before sending, so a retry can’t send it twice.'), '(joseph, nudge, today)'),
      line('if the slot is taken, stop: already sent'),
      line(c('sendToAddress', 'Hands the finished email to the mail service.'), '(joseph’s address)'),
      line('if that fails, say so, and never break the nudge'),
    ],
  },
}

/** How a part reads in the method that calls it. */
const CALLED: Record<PartId, Line[]> = (() => {
  const to = (part: PartId, name: string, tip: string): Call => ({ name, tip, part })
  return {
    button: [],
    route: [line('ask the server: ', to('route', 'POST nudge', 'The one way in from a phone. It finds out who is asking, and passes it on.'), '(group, joseph)')],
    service: [line(to('service', 'NudgeService.send', 'In charge of one nudge, from checking it to sending it.'), '(group, joseph, tom)')],
    access: [line(to('access', 'requireMember', 'Stops a stranger. Gives back the group when Tom belongs in it.'), '(tom, group)')],
    lock: [line(to('lock', 'lock joseph', 'From here until the save, every other nudge to Joseph waits.'))],
    facts: [line('facts = ', to('facts', 'factsOf', 'Reads everything the rules need to know about Joseph and today. Decides nothing.'), '(group, joseph, tom)')],
    rules: [line('answer = ', to('rules', 'nudgeRefusal', 'Your contract: who can be nudged, how often, and how loud. Reads nothing itself.'), '(facts)'), under('if it is no, stop and tell tom why')],
    bell: [line(to('bell', 'notifyNudged', 'Saves the nudge. If this fails, there was no nudge.'), '(group, joseph, tom, today)')],
    push: [line('if it may be loud, ', to('push', 'sendGuardedPush', 'Buzzes Joseph’s phone, once at most. A failure here never undoes the nudge.'), '(joseph)')],
    email: [line('if it may be loud, ', to('email', 'sendGuardedEmail', 'Sends the email, once at most, and not if Joseph turned emails off.'), '(joseph)')],
  }
})()

/** A card's method: its own work, then what your wires make it call. */
export function methodOf(id: PartId, wires: Wire[]): { head: string; lines: Array<Line & { wired?: boolean }> } {
  const m = METHODS[id]
  return { head: m.head, lines: [...m.body, ...wires.filter((w) => w.from === id).flatMap((w) => CALLED[w.to].map((l) => ({ ...l, wired: true }))), ...(m.end ?? [])] }
}
