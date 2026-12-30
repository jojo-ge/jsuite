import type { ContractContent } from '../app/utils/contractPage'

/** A page of two decisions, as a session sends it: a clash between them, an earlier decision against one answer, a big gap and a small one. */
export const contractContent = (): ContractContent => ({
  why: {
    title: "Members can't build up a post through the day",
    lead: 'They get one moment to post, and what happens after it is left out.',
    problem: [{ head: 'A post is made in one sitting', text: 'Someone who posts at noon cannot add the sunset.', source: 'DOC-361' }],
    pull: '',
    examples: [{ who: 'Maya', story: 'Maya hikes on Saturday and takes three photos.', today: 'Maya posts at 9:00 and leaves out the summit.', after: 'Maya saves a draft and posts on Sunday.' }],
    shared: 'Two builds use the same photo storage.',
    risks: [{ head: 'A photo is lost for good', text: 'There is no undo.', source: 'DOC-359' }],
    not: 'What the screens look like.',
  },
  decisions: [
    {
      id: 'zone', group: 'When a day ends', title: 'Whose midnight', context: 'A draft closes at the end of its day.', question: 'When a member travels, which midnight closes the draft?',
      who: 'Sam', story: 'Sam starts a draft in London and lands in Dubai at 21:00.', known: [{ text: 'A draft closes at the end of its day.', source: 'DOC-346' }],
      block: { kind: 'clocks', columns: ['In Dubai', 'In London'], rows: [['Sam lands', '21:00', '17:00'], ['Does a photo still join?', '00:30', '20:30']], hot: 1 },
      tickets: ['TICK-2'],
      picks: [
        { id: 'now', name: 'Where they are now', say: 'The day ends where the member is.', ending: 'The photo is refused.', catch: '', conflict: null, recommended: true, code: [{ file: 'shared/day.ts', text: 'closesAt(member: Member): Date' }], gaps: [] },
        { id: 'start', name: 'Where the draft was started', say: 'The day ends where the draft was started.', ending: 'The photo joins, until 4:00 in Dubai.', catch: 'The app needs to say whose midnight it is.', conflict: { text: 'The rest of the app uses the time zone the member is in.', source: 'ADR-0022' }, recommended: false, code: [{ file: 'shared/day.ts', text: 'closesAt(draft: Draft): Date' }], gaps: [] },
      ],
    },
    {
      id: 'late', group: 'When a day ends', title: 'A photo that arrives late', context: 'A photo needs time to upload.', question: 'When a photo is sent before the deadline and arrives after it, should it count?',
      who: 'Priya', story: 'Priya presses "Add" at 23:58 and the video arrives at 00:01.', known: [], block: null, tickets: ['TICK-2', 'TICK-3'],
      picks: [
        { id: 'arrived', name: 'It has to arrive in time', say: 'A photo counts when it arrives before the deadline.', ending: 'The video is refused.', catch: 'Priya loses it to slow Wi-Fi.', conflict: null, recommended: true, code: [{ file: 'shared/late.ts', text: '// refused after the deadline' }], gaps: [] },
        {
          id: 'pressed', name: 'Pressing in time is enough', say: 'A photo counts when it was sent in time.', ending: 'The video joins.', catch: '', conflict: null, recommended: false, code: [{ file: 'shared/late.ts', text: 'pressedAgoMs: number' }],
          gaps: [
            { id: 'limit', question: 'How late may it arrive?', value: 'Up to 10 minutes', big: true, alternatives: ['Any time'], why: 'A day is really over later.' },
            { id: 'name', question: 'What is the field called?', value: 'pressedAgoMs', big: false, alternatives: [], why: '' },
          ],
        },
      ],
    },
  ],
  clashes: [{ id: 'late=pressed+zone=start', when: { zone: 'start', late: 'pressed' }, open: 'late', text: 'Two exceptions on one evening.' }],
  base: [{ file: 'shared/day.ts', text: '// days' }],
})
