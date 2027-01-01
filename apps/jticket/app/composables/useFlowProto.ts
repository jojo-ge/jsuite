// PROTOTYPE — throwaway (branch prototype/contract-flow). The state behind the six
// layouts of the contract- and design-driven flow at /prototype/flow. Everything is in
// memory: no agent, no repo and no store is touched, and a reload starts over. The feature
// ("Pause a commitment") is an example, not a decision about trythings.
import { computed, onBeforeUnmount, onMounted, reactive, watch, type Ref } from 'vue'

export type StepId = 'grill' | 'design' | 'contract' | 'join' | 'review' | 'rewrite' | 'lock' | 'build'
export const FLOW_STEPS: { id: StepId; n: number; label: string; part: string; verb: string; ask: string; icon: string }[] = [
  { id: 'grill', n: 1, label: 'Grill', part: 'With you', verb: 'Settle the feature', ask: 'Decide what the feature does, and what is out of scope.', icon: 'i-lucide-message-circle-question' },
  { id: 'design', n: 2, label: 'Design', part: 'With you', verb: 'Approve the screens', ask: 'Click through every screen on fake data and change what is wrong.', icon: 'i-lucide-smartphone' },
  { id: 'contract', n: 3, label: 'Contract', part: 'With you', verb: 'Settle the rules', ask: 'Set each rule. It is real code, and its example is a test.', icon: 'i-lucide-scroll-text' },
  { id: 'join', n: 4, label: 'Join', part: 'With you', verb: 'Accept the MVP', ask: 'Swap the fake data for the real database, then walk through it.', icon: 'i-lucide-plug' },
  { id: 'review', n: 5, label: 'Architecture', part: 'Hand-off', verb: 'Finish the review', ask: 'Trace one action through the code, settle what is weak, and explain it back.', icon: 'i-lucide-waypoints' },
  { id: 'rewrite', n: 6, label: 'Rewrite', part: 'Hand-off', verb: 'Accept the words', ask: 'Planning comments go. Read what replaces them.', icon: 'i-lucide-eraser' },
  { id: 'lock', n: 7, label: 'Lock', part: 'Hand-off', verb: 'Lock and hand off', ask: 'Fix the contract, and choose the gaps that agents fill.', icon: 'i-lucide-lock' },
  { id: 'build', n: 8, label: 'Build', part: 'Without you', verb: 'Finished', ask: 'An agent fills the gaps. You are only asked when the contract is wrong.', icon: 'i-lucide-hammer' },
]

export const P = {
  rules: 'contracts/pause/rules.ts',
  tests: 'contracts/pause/rules.test.ts',
  page: 'contracts/pause/README.md',
  sheet: 'layers/ui/app/components/App/Commitments/UIAppPauseSheet.vue',
  card: 'layers/ui/app/components/App/Commitments/UIAppCommitmentCard.vue',
  member: 'layers/ui/app/components/App/Groups/UIAppMemberRow.vue',
  use: 'app/composables/commitments/usePauseCommitment.ts',
  route: 'server/routes/api/commitments/[id]/pause.post.ts',
  service: 'server/services/pause.service.ts',
  schema: 'server/database/schema/pause.ts',
} as const

const FILES: Record<string, string> = {
  [P.rules]: `// planning: we said 7 days in the chat, maybe look at this again later??
export const MAX_PAUSE_DAYS = 7
export const MAX_PAUSES_PER_SEASON = 1
export const MAY_COVER_MISSED_DAYS = false
export const POSTING_ENDS_A_PAUSE = true

export type CommitmentState = 'active' | 'paused' | 'withdrawn'

export type PauseRefusal =
  | 'not-active'
  | 'day-already-missed'
  | 'too-long'
  | 'already-used'

export interface CommitmentNow {
  state: CommitmentState
  today: string
  pausesUsed: number
}

export interface PauseRequest {
  startsOn: string
  days: number
}

// first version had this check in the route, moved here in step 3
export function checkPause(now: CommitmentNow, ask: PauseRequest): PauseRefusal | null {
  if (now.state !== 'active') return 'not-active'
  if (!MAY_COVER_MISSED_DAYS && ask.startsOn < now.today) return 'day-already-missed'
  if (ask.days > MAX_PAUSE_DAYS) return 'too-long'
  if (now.pausesUsed >= MAX_PAUSES_PER_SEASON) return 'already-used'
  return null
}

export function stateAfterPost(state: CommitmentState): CommitmentState {
  if (state === 'paused' && POSTING_ENDS_A_PAUSE) return 'active'
  return state
}
`,
  [P.tests]: `import { describe, expect, it } from 'vitest'
import { checkPause, stateAfterPost } from './rules'

const maya = { state: 'active', today: '2027-01-12', pausesUsed: 0 } as const

describe('pausing a commitment', () => {
  it('Maya has the flu and pauses for 7 days', () => {
    expect(checkPause(maya, { startsOn: '2027-01-12', days: 7 })).toBeNull()
  })

  it('Tom asks for 10 days because of a holiday', () => {
    expect(checkPause(maya, { startsOn: '2027-01-12', days: 10 })).toBe('too-long')
  })

  it('Maya asks for a second pause in the same season', () => {
    expect(checkPause({ ...maya, pausesUsed: 1 }, { startsOn: '2027-01-12', days: 2 })).toBe('already-used')
  })

  it('Maya tries to cover the Monday she already missed', () => {
    expect(checkPause(maya, { startsOn: '2027-01-11', days: 3 })).toBe('day-already-missed')
  })

  it('Maya feels better and posts on Friday', () => {
    expect(stateAfterPost('paused')).toBe('active')
  })
})
`,
  [P.page]: `# Contract: Pause a commitment

A member who is ill or away can pause their commitment. Paused days are not owed.

- Rules: [rules.ts](rules.ts)
- Examples: [rules.test.ts](rules.test.ts)
- Changes: Commitment, Group feed
`,
  [P.sheet]: `<script setup lang="ts">
// Step 2 feedback: make the end date bigger (done), try green?? (not done)
const props = defineProps<{ maxDays: number; busy: boolean; refusal: string | null }>()
const emit = defineEmits<{ pause: [days: number]; close: [] }>()
const startsOn = ref(today())
const days = ref(4)
</script>

<template>
  <UICoreSheet @close="emit('close')">
    <h2>Take a break</h2>
    <p>Your group will see that you are paused.</p>

    <UICoreStartDay v-model="startsOn" />
    <UICoreStepper v-model="days" :min="1" />
    <UICoreNotice v-if="props.refusal" :text="props.refusal" />

    <UICoreButton :loading="props.busy" @click="emit('pause', days)">Pause my commitment</UICoreButton>
  </UICoreSheet>
</template>
`,
  [P.card]: `<script setup lang="ts">
const props = defineProps<{ pausedUntil: string | null; left: number }>()
const emit = defineEmits<{ post: []; pause: [] }>()
</script>

<template>
  <UICoreCard>
    <h3>Three swims a week</h3>

    <template v-if="props.pausedUntil">
      <p>Paused until <b>{{ props.pausedUntil }}</b></p>
      <p>Post a swim and your pause ends.</p>
    </template>
    <UIAppWeekDots v-else :left="props.left" />

    <UICoreButton @click="emit('post')">Post a swim</UICoreButton>
    <UICoreLink v-if="!props.pausedUntil" @click="emit('pause')">Take a break</UICoreLink>
  </UICoreCard>
</template>
`,
  [P.member]: `<script setup lang="ts">
const props = defineProps<{ name: string; lastPost: string; pausedUntil: string | null }>()
</script>

<template>
  <UICoreRow>
    <UICoreAvatar :name="props.name" />
    <b>{{ props.name }}</b>
    <span v-if="props.pausedUntil">Paused until {{ props.pausedUntil }}</span>
    <span v-else>{{ props.lastPost }}</span>
  </UICoreRow>
</template>
`,
  [P.use]: `import type { PauseRequest } from '~~/contracts/pause/rules'
import { groupKeys } from '~/composables/groups/keys'

// FAKE until step 4: this used to return a made-up answer after 400 ms
export function usePauseCommitment(commitmentId: string) {
  return useMutation({
    send: (ask: PauseRequest) =>
      apiFetch(\`/api/commitments/\${commitmentId}/pause\`, { method: 'POST', body: ask }),
    invalidate: () => [groupKeys.feed()],
  })
}
`,
  [P.route]: `export default defineApiHandler(async ({ event, db, user }) => {
  const id = getRouterParam(event, 'id')!
  const ask = await readValidatedBody(event, pauseRequestSchema.parse)

  // the agent asked if the route should check the rule, answer was no
  return new PauseService(db).pause(user.id, id, ask)
})
`,
  [P.service]: `import { checkPause, type PauseRequest } from '~~/contracts/pause/rules'

export class PauseService {
  constructor(private db: Db) {}

  async pause(userId: string, commitmentId: string, ask: PauseRequest) {
    return this.db.transaction(async (tx) => {
      // lock the row, two taps on a slow phone made two pauses in the walkthrough
      const now = await commitmentForUpdate(tx, commitmentId, userId)

      const refusal = checkPause(now, ask)
      if (refusal) throw conflict(refusal)

      await tx.insert(commitmentPause).values({ commitmentId, ...ask })
      await tx.update(commitment).set({ state: 'paused' }).where(eq(commitment.id, commitmentId))
    })
  }
}
`,
  [P.schema]: `export const commitmentPause = pgTable('commitment_pause', {
  id: uuid('id').primaryKey().defaultRandom(),
  commitmentId: uuid('commitment_id').notNull().references(() => commitment.id, { onDelete: 'cascade' }),
  startsOn: date('starts_on').notNull(),
  // TODO ask whether we store the end date too?
  days: integer('days').notNull(),
  endedEarlyAt: timestamp('ended_early_at'),
})
`,
}

export const QUESTIONS = [
  {
    id: 'see',
    q: 'Who can see that a member is paused?',
    story: 'Maya has the flu on Tuesday and pauses her three swims a week. On Wednesday Tom opens the group.',
    options: [
      { id: 'group', label: 'The whole group, without a reason', ending: 'Tom sees "Paused until Friday" beside Maya and leaves her to rest.', rec: true },
      { id: 'self', label: 'Only the member', ending: 'Tom sees no post from Maya and messages her to ask what happened.' },
    ],
  },
  {
    id: 'missed',
    q: 'Can a pause cover a day that was already missed?',
    story: 'Maya was ill on Monday too, but only thinks of pausing on Tuesday.',
    options: [
      { id: 'no', label: 'No, a pause starts today or later', ending: 'Monday stays missed. Maya can still post for it within the week.', rec: true },
      { id: 'yes', label: 'Yes, it may start in the past', ending: 'Monday is wiped. So is any other day a member would like to forget.' },
    ],
  },
  {
    id: 'all',
    q: 'Can the organiser pause the whole group?',
    story: 'The whole group goes to a wedding for a weekend.',
    options: [
      { id: 'out', label: 'Not in this feature', ending: 'Each member pauses for themselves. It goes on the out-of-scope list.', rec: true },
      { id: 'in', label: 'Yes, include it', ending: 'One tap pauses six people, also the one who wanted to keep going.' },
    ],
  },
]

export type Scene = 'ask' | 'loading' | 'paused' | 'refused' | 'failed' | 'friend'
export const SCENES: { id: Scene; label: string; who: string; note: string }[] = [
  { id: 'ask', label: 'Asking for a pause', who: 'Maya', note: 'The sheet, opened from her commitment.' },
  { id: 'loading', label: 'Waiting on a slow phone', who: 'Maya', note: 'The button holds, so a second tap does nothing.' },
  { id: 'paused', label: 'Paused', who: 'Maya', note: 'Her card says when it ends, and how to end it early.' },
  { id: 'refused', label: 'Refused by a rule', who: 'Maya', note: 'It says which rule, in her words.' },
  { id: 'failed', label: 'No connection', who: 'Maya', note: 'Nothing was saved, and she can try again.' },
  { id: 'friend', label: 'What a friend sees', who: 'Tom', note: 'The group, with Maya paused.' },
]

export type RuleId = 'length' | 'once' | 'missed' | 'post'
export const RULES: { id: RuleId; title: string; constant: string; kind: 'number' | 'boolean'; example: string; expect: string; line: string; test: string }[] = [
  { id: 'length', title: 'How long a pause can be', constant: 'MAX_PAUSE_DAYS', kind: 'number', example: 'Maya has the flu and asks for 7 days. Tom asks for 10 because of a holiday.', expect: 'Maya gets her pause. Tom is refused.', line: 'ask.days > MAX_PAUSE_DAYS', test: '7 days is allowed, 10 is refused' },
  { id: 'once', title: 'How many pauses in a season', constant: 'MAX_PAUSES_PER_SEASON', kind: 'number', example: 'Maya paused in January. In February, still the same season, she asks again.', expect: 'The second pause is refused.', line: 'now.pausesUsed >=', test: 'a second pause is refused' },
  { id: 'missed', title: 'Whether it can cover a missed day', constant: 'MAY_COVER_MISSED_DAYS', kind: 'boolean', example: 'On Tuesday, Maya asks for a pause that starts on Monday.', expect: 'Refused: Monday is already missed.', line: '!MAY_COVER_MISSED_DAYS', test: 'a start in the past is refused' },
  { id: 'post', title: 'What posting does to a pause', constant: 'POSTING_ENDS_A_PAUSE', kind: 'boolean', example: 'Maya paused until Sunday, but swims on Friday and posts.', expect: 'Her pause ends on Friday.', line: 'POSTING_ENDS_A_PAUSE) return', test: 'a post ends the pause' },
]

export const LINKS = [
  { id: 'table', label: 'The pause table', file: P.schema, from: 'an array in memory', to: 'commitment_pause in Postgres' },
  { id: 'service', label: 'Saving a pause', file: P.service, from: 'always says yes', to: 'one transaction that checks the rules' },
  { id: 'route', label: 'The API', file: P.route, from: 'a 400 ms wait', to: 'POST /api/commitments/:id/pause' },
  { id: 'feed', label: 'What friends see', file: P.use, from: 'three made-up friends', to: 'the group feed, refreshed after a pause' },
]
export const WALKS = [
  { id: 'w1', label: 'Pause Maya, reload, and she is still paused' },
  { id: 'w2', label: 'Ask for too many days, and read the refusal' },
  { id: 'w3', label: 'Open the group as Tom, and see that she is paused' },
]

/** One real action, screen to storage. `own` = what this module alone decides. */
export const TRACE = [
  { id: 't1', label: 'Pause sheet', layer: 'Screen', file: P.sheet, line: "emit('pause', days)", own: 'How it looks. It knows no rule.', does: 'Maya picks 4 days and taps Pause.' },
  { id: 't2', label: 'usePauseCommitment', layer: 'Composable', file: P.use, line: 'apiFetch(', own: 'Calling the API, and what to refresh after.', does: 'Sends the request, then refreshes the feed.' },
  { id: 't3', label: 'POST …/pause', layer: 'Route', file: P.route, line: 'new PauseService', own: 'Who is asking, and that the request is well formed.', does: 'Reads the request and hands it on.' },
  { id: 't4', label: 'PauseService', layer: 'Service', file: P.service, line: 'checkPause(now, ask)', own: 'The transaction: lock, check, save.', does: 'Locks the commitment and asks the contract.' },
  { id: 't5', label: 'checkPause', layer: 'Contract', file: P.rules, line: 'export function checkPause', own: 'Every rule. Nothing else may answer this.', does: 'Says yes, or names the rule that refuses.' },
  { id: 't6', label: 'commitment_pause', layer: 'Storage', file: P.schema, line: "pgTable('commitment_pause'", own: 'What is kept.', does: 'Keeps one row for the pause.' },
]

export const FINDINGS = [
  {
    id: 'two-facts', title: '"Paused" is stored twice', file: P.service, line: "set({ state: 'paused' })",
    why: 'The commitment says paused, and the pause row says it too. When the days run out, something has to change both, or Maya stays paused forever.',
    options: [
      { id: 'derive', label: 'Work it out from the pause row', note: 'One fact. A pause ends by itself.', rec: true },
      { id: 'keep', label: 'Keep both, and add a nightly job', note: 'Faster to read, and one more thing that can fail.' },
    ],
  },
  {
    id: 'limit', title: 'The sheet lets her pick 30 days', file: P.sheet, line: ':min="1"',
    why: 'The stepper has no upper limit, so Maya learns the rule only when she is refused.',
    options: [
      { id: 'pass', label: 'Give the sheet the limit from the contract', note: 'The rule stays in one place, and the screen only shows it.', rec: true },
      { id: 'keep', label: 'Leave it, the refusal is clear enough', note: 'Less to pass around.' },
    ],
  },
]

export const WORDS: { id: string; file: string; before: string; after: string; fate: 'Removed' | 'Rewritten' | 'Moved to the contract'; why: string }[] = [
  { id: 'c1', file: P.rules, before: '// planning: we said 7 days in the chat, maybe look at this again later??\n', after: '', fate: 'Removed', why: 'You settled the number in the contract step.' },
  { id: 'c2', file: P.rules, before: '// first version had this check in the route, moved here in step 3\n', after: '/** The only place that decides whether a pause is allowed. */\n', fate: 'Rewritten', why: 'The history is in git. What matters is that nothing else decides this.' },
  { id: 'c3', file: P.service, before: '      // lock the row, two taps on a slow phone made two pauses in the walkthrough\n', after: '      // Locked, so that two taps at once cannot make two pauses.\n', fate: 'Rewritten', why: 'A real reason, kept without the story.' },
  { id: 'c4', file: P.route, before: '  // the agent asked if the route should check the rule, answer was no\n', after: '', fate: 'Moved to the contract', why: 'The contract now says that routes check no rule.' },
  { id: 'c5', file: P.sheet, before: '// Step 2 feedback: make the end date bigger (done), try green?? (not done)\n', after: '', fate: 'Removed', why: 'Notes from the design step.' },
  { id: 'c6', file: P.use, before: '// FAKE until step 4: this used to return a made-up answer after 400 ms\n', after: '', fate: 'Removed', why: 'It is not fake any more, so an agent would be misled.' },
  { id: 'c7', file: P.schema, before: '  // TODO ask whether we store the end date too?\n', after: '', fate: 'Removed', why: 'Settled in the review: the end is worked out.' },
]

export const GAPS = [
  { id: 'g1', title: 'End a pause early from the card', kind: 'Side path', why: 'Only posting ends it today.' },
  { id: 'g2', title: 'Two phones pause at the same moment', kind: 'Race', why: 'Locked, but nothing tests it.' },
  { id: 'g3', title: 'The reply is lost, and Maya taps again', kind: 'Failure', why: 'She would read "already used" for a pause she has.' },
  { id: 'g4', title: 'The season ends during a pause', kind: 'Side path', why: 'The recap counts paused days as missed.' },
  { id: 'g5', title: 'Seasons that are live when this ships', kind: 'Release', why: 'The old version must ignore the new table.' },
  { id: 'g6', title: 'Browser test of the main path', kind: 'Missing test', why: 'The walkthrough was by hand.' },
]

export const REGISTER = [
  { id: 'C-014', name: 'Pause a commitment', state: 'new', note: 'This plan writes it' },
  { id: 'C-003', name: 'Commitment', state: 'changed', note: 'Paused days are not owed' },
  { id: 'C-006', name: 'Group feed', state: 'changed', note: 'A paused member is shown' },
  { id: 'C-009', name: 'Season recap', state: 'missing', note: 'Touched by a gap, and has no contract yet' },
]

type Files = Record<string, string>
const num = (f: Files, name: string) => Number(f[P.rules]!.match(new RegExp(`${name}\\s*=\\s*(\\d+)`))?.[1] ?? 0)
const flag = (f: Files, name: string) => new RegExp(`${name}\\s*=\\s*true`).test(f[P.rules]!)
/** The rules and the words as the code has them: change either in the editor and the screens follow. */
export const readLimits = (f: Files) => ({ days: num(f, 'MAX_PAUSE_DAYS'), pauses: num(f, 'MAX_PAUSES_PER_SEASON'), missed: flag(f, 'MAY_COVER_MISSED_DAYS'), post: flag(f, 'POSTING_ENDS_A_PAUSE') })
export const readWords = (f: Files) => ({
  title: f[P.sheet]!.match(/<h2>([^<]*)<\/h2>/)?.[1] ?? '',
  line: f[P.sheet]!.match(/<p>([^<]*)<\/p>/)?.[1] ?? '',
  button: f[P.sheet]!.match(/<UICoreButton[^\n]*>([^<]*)<\/UICoreButton>/)?.[1] ?? '',
  hint: f[P.card]!.match(/<p>([^<{]*)<\/p>/)?.[1] ?? '',
})
const withRule = (f: Files, id: RuleId, v: number | boolean): Files => ({ ...f, [P.rules]: f[P.rules]!.replace(new RegExp(`(${RULES.find((r) => r.id === id)!.constant}\\s*=\\s*)\\w+`), `$1${v}`) })
const withSheet = (f: Files, tag: 'h2' | 'p', text: string): Files => ({ ...f, [P.sheet]: f[P.sheet]!.replace(new RegExp(`<${tag}>[^<]*</${tag}>`), `<${tag}>${text}</${tag}>`) })
/** The code after an answer, of the grill or of the review. Every answer can be taken back by picking the other. */
function withOption(f: Files, id: string, o: string): Files {
  if (id === 'missed') return withRule(f, 'missed', o === 'yes')
  if (id === 'see') return withSheet(f, 'p', o === 'group' ? 'Your group will see that you are paused.' : 'Only you will see that you are paused.')
  if (id === 'all') return { ...f, [P.page]: f[P.page]!.replace(/- (Out of|In) scope:[^\n]*\n/, '').replace(/(- Changes:[^\n]*\n)/, `$1- ${o === 'out' ? 'Out of' : 'In'} scope: pausing the whole group at once\n`) }
  if (id === 'two-facts') {
    const bare = f[P.service]!.replace(/\n +await tx\.update\(commitment\)[^\n]*/, '')
    return { ...f, [P.service]: o === 'derive' ? bare : bare.replace(/(\n +await tx\.insert[^\n]*)/, "$1\n      await tx.update(commitment).set({ state: 'paused' }).where(eq(commitment.id, commitmentId))") }
  }
  if (id === 'limit') {
    const bare = f[P.sheet]!.replace(' :max="props.maxDays"', '')
    return { ...f, [P.sheet]: o === 'pass' ? bare.replace(':min="1" />', ':min="1" :max="props.maxDays" />') : bare }
  }
  return f
}
export function diffLines(a = '', b = '') {
  const A = a.split('\n'), B = b.split('\n')
  return { minus: A.filter((l) => l.trim() && !B.includes(l)), plus: B.filter((l) => l.trim() && !A.includes(l)) }
}

const fresh = () => ({
  files: { ...FILES } as Record<string, string>,
  open: P.rules as string,
  reveal: '' as string,
  answers: {} as Record<string, string>,
  scenes: {} as Record<string, boolean>,
  rules: {} as Record<string, boolean>,
  links: {} as Record<string, 'busy' | 'real'>,
  walks: {} as Record<string, boolean>,
  findings: {} as Record<string, string>,
  traced: {} as Record<string, boolean>,
  explained: '' as string,
  explainedOk: false,
  words: {} as Record<string, boolean>,
  after: Object.fromEntries(WORDS.map((w) => [w.id, w.after.trim()])) as Record<string, string>,
  gaps: Object.fromEntries(GAPS.map((g) => [g.id, true])) as Record<string, boolean>,
  done: {} as Partial<Record<StepId, boolean>>,
  bigDate: false,
  chat: [] as { id: number; step: StepId; who: 'you' | 'agent'; text: string; at?: string }[],
  notes: [] as { file: string; line: number; q: string; a: string }[],
  built: {} as Record<string, 'busy' | 'done'>,
  phase: '' as '' | 'gaps' | 'asking' | 'review' | 'gate' | 'shipped',
  proposal: '' as '' | 'accepted' | 'declined',
  at: {} as Partial<Record<StepId, number>>,
  seen: {} as Record<string, boolean>,
  point: '' as string,
  was: null as Files | null,
  trying: null as { id: string; o: string; label: string } | null,
})

const s = reactive(fresh())
let run = 0
let before: Pick<typeof s, 'files' | 'answers' | 'findings' | 'was'> | null = null

export function useFlowProto() {
  const limits = computed(() => readLimits(s.files))
  const words = computed(() => readWords(s.files))
  const passes = (id: RuleId) => {
    const l = limits.value
    return { length: l.days >= 7 && l.days < 10, once: l.pauses === 1, missed: !l.missed, post: l.post }[id]
  }
  const ruleValue = (id: RuleId) => {
    const l = limits.value
    return { length: l.days, once: l.pauses, missed: l.missed, post: l.post }[id]
  }
  const ruleText = (id: RuleId) => {
    const l = limits.value
    return {
      length: `A pause is at most ${l.days} day${l.days === 1 ? '' : 's'}.`,
      once: l.pauses === 1 ? 'A member pauses once in a season.' : `A member pauses at most ${l.pauses} times in a season.`,
      missed: l.missed ? 'A pause may cover days already missed.' : 'A pause starts today or later.',
      post: l.post ? 'Posting ends the pause.' : 'Posting leaves the pause on.',
    }[id]
  }
  function setRule(id: RuleId, value: number | boolean) {
    s.was = { ...s.files }
    s.files = withRule(s.files, id, value)
    s.rules[id] = false
  }

  function answer(q: string, o: string) {
    endTry()
    s.was = { ...s.files }
    s.answers[q] = o
    s.files = withOption(s.files, q, o)
    if (q === 'missed') s.rules.missed = false
  }
  function setSheet(tag: 'h2' | 'p', text: string) {
    s.was = { ...s.files }
    s.files = withSheet(s.files, tag, text)
  }

  // Pointing at an answer shows it everywhere (code, screens, file list) and leaves no trace.
  function tryOption(id: string, o: string, label: string) {
    endTry()
    before = { files: s.files, answers: s.answers, findings: s.findings, was: s.was }
    s.trying = { id, o, label }
    s.was = before.files
    Object.assign(s, seenWith(id, o))
  }
  function endTry() {
    if (!before) return
    Object.assign(s, before)
    before = null
    s.trying = null
  }
  /** The state as it would be with this answer, for a phone that shows only that. */
  function seenWith(id: string, o: string) {
    const q = QUESTIONS.some((x) => x.id === id)
    return { files: withOption(s.files, id, o), answers: q ? { ...s.answers, [id]: o } : s.answers, findings: q ? s.findings : { ...s.findings, [id]: o } }
  }
  /** What sets one answer's code apart from the other's. */
  function writes(id: string, o: string, other: string, file: string) {
    return diffLines(withOption(s.files, id, other)[file], withOption(s.files, id, o)[file])
  }

  /** What is still to do in a step, in words. Empty = it can be finished. */
  function left(step: StepId): string {
    const n = (done: number, all: number, what: string) => (done < all ? `${all - done} ${what}${all - done === 1 ? '' : 's'} left` : '')
    const on = (o: Record<string, unknown>, ids: { id: string }[]) => ids.filter((x) => o[x.id]).length
    if (step === 'grill') return n(on(s.answers, QUESTIONS), QUESTIONS.length, 'question')
    if (step === 'design') return n(on(s.scenes, SCENES), SCENES.length, 'screen')
    if (step === 'contract') return RULES.some((r) => s.rules[r.id] && !passes(r.id)) ? 'A rule and its example disagree' : n(on(s.rules, RULES), RULES.length, 'rule')
    if (step === 'join') return n(LINKS.filter((l) => s.links[l.id] === 'real').length, LINKS.length, 'connection') || n(on(s.walks, WALKS), WALKS.length, 'check')
    if (step === 'review') return n(on(s.findings, FINDINGS), FINDINGS.length, 'weak spot') || (s.explainedOk ? '' : 'Explain it back')
    if (step === 'rewrite') return n(on(s.words, WORDS), WORDS.length, 'comment')
    if (step === 'build') return s.phase === 'shipped' ? '' : s.phase === 'asking' ? 'The agent needs an answer' : 'Agents are working'
    return ''
  }
  const progress = (step: StepId) => {
    const part = (o: Record<string, unknown>, ids: { id: string }[]) => ids.filter((x) => o[x.id]).length / ids.length
    if (s.done[step]) return 1
    return { grill: part(s.answers, QUESTIONS), design: part(s.scenes, SCENES), contract: part(s.rules, RULES), join: (part(s.links, LINKS) + part(s.walks, WALKS)) / 2, review: (part(s.findings, FINDINGS) + (s.explainedOk ? 1 : 0)) / 2, rewrite: part(s.words, WORDS), lock: 0, build: part(s.built, GAPS) }[step]
  }

  function connect(id: string) {
    if (s.links[id]) return
    s.links[id] = 'busy'
    const r = run
    setTimeout(() => { if (r === run) s.links[id] = 'real' }, 900)
  }
  function settleFinding(id: string, o: string) {
    endTry()
    s.was = { ...s.files }
    s.findings[id] = o
    s.files = withOption(s.files, id, o)
  }
  /** The parts of the path an explanation has to name. A word match: the real one is an agent reading it. */
  const explainParts = computed(() => {
    const t = s.explained.toLowerCase()
    return [
      { id: 'a', label: 'The screen only asks', hit: /sheet|screen|button|taps?/.test(t) },
      { id: 'b', label: 'The server handles it in one transaction', hit: /service|server|transaction|route|api/.test(t) },
      { id: 'c', label: 'The contract alone decides', hit: /contract|rule|checkpause/.test(t) },
      { id: 'd', label: 'One row is the only record', hit: /row|table|database|stored?|saved?/.test(t) },
    ]
  })
  function checkExplain() {
    s.explainedOk = explainParts.value.every((p) => p.hit)
  }
  function acceptWord(id: string) {
    const w = WORDS.find((x) => x.id === id)!
    if (s.words[id]) return
    const indent = w.before.match(/^ */)![0]
    const text = s.after[id]!.trim()
    s.files[w.file] = s.files[w.file]!.replace(w.before, text ? `${indent}${text}\n` : '')
    if (id === 'c4') s.files[P.page] += '\nRoutes check no rule. Only `checkPause` decides.\n'
    s.words[id] = true
  }

  /** The file is fixed: agents propose, they don't edit. */
  const locked = (file: string) => !!s.done.lock && (file.startsWith('contracts/') || file.startsWith('layers/ui/'))

  function finish(step: StepId): StepId {
    s.done[step] = true
    if (step === 'lock') startBuild()
    const i = FLOW_STEPS.findIndex((x) => x.id === step)
    return FLOW_STEPS[Math.min(i + 1, FLOW_STEPS.length - 1)]!.id
  }
  /** Do a step the recommended way, leaving what was already settled. */
  function fill(step: StepId) {
    if (step === 'grill') for (const q of QUESTIONS) if (!s.answers[q.id]) answer(q.id, q.options.find((o) => o.rec)!.id)
    if (step === 'design') for (const x of SCENES) s.scenes[x.id] = true
    if (step === 'contract') for (const r of RULES) { if (!passes(r.id)) setRule(r.id, { length: 7, once: 1, missed: false, post: true }[r.id]); s.rules[r.id] = true }
    if (step === 'join') { for (const l of LINKS) s.links[l.id] = 'real'; for (const w of WALKS) s.walks[w.id] = true }
    if (step === 'review') {
      for (const f of FINDINGS) if (!s.findings[f.id]) settleFinding(f.id, f.options.find((o) => o.rec)!.id)
      for (const t of TRACE) s.traced[t.id] = true
      if (!s.explainedOk) { s.explained = 'The sheet only asks. The service takes it in one transaction, the contract decides whether it is allowed, and one row is stored.'; checkExplain() }
    }
    if (step === 'rewrite') for (const w of WORDS) acceptWord(w.id)
    for (const x of itemsOf(step)) s.seen[x.id] = true
    s.was = null
  }
  /** Going straight to a later step finishes the ones before it, so that no step is ever seen empty. */
  function arrive(step: StepId) {
    for (const x of FLOW_STEPS) {
      if (x.id === step) return
      if (!s.done[x.id]) { fill(x.id); finish(x.id) }
    }
  }

  const picked = computed(() => GAPS.filter((g) => s.gaps[g.id]))
  function startBuild() {
    if (s.phase) return
    s.phase = 'gaps'
    work(0, run)
  }
  function work(i: number, r: number) {
    if (r !== run) return
    const g = picked.value[i]
    if (!g) {
      s.phase = 'review'
      setTimeout(() => { if (r === run) s.phase = 'gate' }, 3500)
      setTimeout(() => { if (r === run) s.phase = 'shipped' }, 7000)
      return
    }
    s.built[g.id] = 'busy'
    // The one time it comes back: a gap the contract has no answer for.
    if (g.id === 'g3' && !s.proposal) { s.phase = 'asking'; return }
    setTimeout(() => { if (r === run) { s.built[g.id] = 'done'; work(i + 1, r) } }, 2600)
  }
  function decide(o: 'accepted' | 'declined') {
    s.proposal = o
    if (o === 'accepted') s.files[P.rules] = s.files[P.rules]!.replace("  if (now.pausesUsed >=", "  if (ask.sameAsLast) return null // the reply was lost: same pause, same answer\n  if (now.pausesUsed >=").replace('  days: number\n}\n\n/**', '  days: number\n  sameAsLast?: boolean\n}\n\n/**')
    s.phase = 'gaps'
    work(picked.value.findIndex((g) => g.id === 'g3'), run)
  }

  function open(file: string, reveal = '') {
    s.open = file
    s.reveal = reveal
  }

  let nextId = s.chat.length
  function say(step: StepId, text: string) {
    s.chat.push({ id: nextId++, step, who: 'you', text })
    const r = run
    setTimeout(() => { if (r === run) s.chat.push({ id: nextId++, step, who: 'agent', text: reply(step, text) }) }, 700)
  }
  function reply(step: StepId, text: string): string {
    const t = text.toLowerCase()
    const days = t.match(/(\d+)\s*day/)
    if (days && (step === 'contract' || step === 'grill' || step === 'design')) {
      setRule('length', Number(days[1]))
      return `Done: MAX_PAUSE_DAYS is ${days[1]} now. ${passes('length') ? 'Every example still holds.' : "Maya's example no longer holds, so one of the two has to change."}`
    }
    if (step === 'design') {
      if (/big|large|date/.test(t)) { s.bigDate = true; s.was = { ...s.files }; s.files = { ...s.files, [P.card]: s.files[P.card]!.replace('<b>{{', '<b class="text-4xl">{{') }; return 'The end date is the largest thing on the paused card now.' }
      if (/warm|kind|friend|soft/.test(t)) { setSheet('h2', 'Rest up, we will keep your place'); return 'I changed the title of the sheet. You can also type it yourself in the code.' }
      if (/short|plain|simple/.test(t)) { setSheet('h2', 'Pause'); return 'The title is one word now.' }
    }
    if (/why|what|how|\?/.test(t)) {
      return {
        grill: 'I recommend the first answer because it keeps the promise visible without asking Maya to explain herself.',
        design: 'This screen takes everything by props, so what you see here is what members get once it is real.',
        contract: 'The rule is one line in checkPause. The screen, the API and the tests all read that line.',
        join: 'The real path replaces the fake one behind the same composable, so no screen changes.',
        review: 'The service locks the commitment first. Without the lock, two taps could both pass the check.',
        rewrite: 'The agent that writes these never saw this chat. It reads only the code and the contract.',
        lock: 'After the lock, a change to these files is refused unless you approved it.',
        build: 'I am on the next gap. Nothing here needs you unless the contract has no answer.',
      }[step]
    }
    return 'Noted. In the real flow the agent acts on this. This prototype only reacts to a few requests, such as "make the end date bigger", "warmer title" or "5 days".'
  }
  function askLine(file: string, line: number, q: string) {
    const text = s.files[file]!.split('\n')[line - 1]?.trim() ?? ''
    const a = /checkPause/.test(text) ? 'The one place that decides. Everything that needs to know asks this function.'
      : /transaction|ForUpdate/.test(text) ? 'The row is locked until the pause is saved, so a second tap waits and is then refused.'
        : /MAX_|MAY_|ENDS/.test(text) ? 'Change it here and the screen, the refusal and the examples follow. Try it.'
          : /invalidate|groupKeys/.test(text) ? 'After a pause the group feed is read again, so Tom sees it without a reload.'
            : `In the real flow the agent answers about this line: ${text.slice(0, 60) || 'an empty line'}.`
    s.notes.push({ file, line, q, a })
  }
  function reset() {
    run++
    before = null
    Object.assign(s, fresh())
  }

  return { s, limits, words, passes, ruleValue, ruleText, setRule, answer, left, progress, connect, settleFinding, explainParts, checkExplain, acceptWord, locked, finish, fill, arrive, picked, decide, open, say, askLine, reset, tryOption, endTry, seenWith, writes }
}

// ---- The three new Workshops (1, 2, 3) share this: a step is a list of things to settle, each with its line of
// code and its screen, taken one at a time.

/** Parts of the app and the line that draws each. */
export const SRC: Record<string, { file: string; line: string }> = {
  title: { file: P.sheet, line: '<h2>' },
  line: { file: P.sheet, line: '    <p>' },
  from: { file: P.sheet, line: '<UICoreStartDay' },
  stepper: { file: P.sheet, line: '<UICoreStepper' },
  refusal: { file: P.sheet, line: '<UICoreNotice' },
  button: { file: P.sheet, line: '<UICoreButton' },
  paused: { file: P.card, line: 'Paused until' },
  hint: { file: P.card, line: 'pause ends' },
  week: { file: P.card, line: '<UIAppWeekDots' },
  post: { file: P.card, line: "emit('post')" },
  open: { file: P.card, line: "emit('pause')" },
  member: { file: P.member, line: 'Paused until' },
  friend: { file: P.member, line: 'v-else' },
  group: { file: P.page, line: 'scope:' },
}

export type Shot = { scene: Scene | null; because?: 'long' | 'used'; n?: number }
export type Item = Shot & { id: string; kind: 'question' | 'scene' | 'rule' | 'connect' | 'walk' | 'path' | 'finding' | 'explain' | 'word' | 'gaps' | 'contracts' | 'build'; label: string; file: string; line: string; src?: string }

export function itemsOf(step: StepId): Item[] {
  if (step === 'grill') return [
    { id: 'see', kind: 'question', label: 'Who sees a pause', file: P.sheet, line: '    <p>', scene: 'friend', src: 'member' },
    { id: 'missed', kind: 'question', label: 'Days already missed', file: P.rules, line: 'MAY_COVER_MISSED_DAYS =', scene: 'ask', src: 'from' },
    { id: 'all', kind: 'question', label: 'Pausing a whole group', file: P.page, line: '- Changes', scene: 'friend', src: 'group' },
  ]
  if (step === 'design') {
    const on: Record<Scene, string> = { ask: 'title', loading: 'button', paused: 'paused', refused: 'refusal', failed: 'refusal', friend: 'member' }
    return SCENES.map((c) => ({ id: c.id, kind: 'scene', label: c.label, file: SRC[on[c.id]]!.file, line: SRC[on[c.id]]!.line, scene: c.id, src: on[c.id] }))
  }
  if (step === 'contract') {
    const on: Record<RuleId, Shot & { src: string }> = { length: { scene: 'refused', because: 'long', src: 'refusal' }, once: { scene: 'refused', because: 'used', src: 'refusal' }, missed: { scene: 'ask', src: 'from' }, post: { scene: 'paused', src: 'hint' } }
    return RULES.map((r) => ({ id: r.id, kind: 'rule', label: r.title, file: P.rules, line: `${r.constant} =`, ...on[r.id] }))
  }
  if (step === 'join') return [
    { id: 'connect', kind: 'connect', label: 'Fake to real', file: P.service, line: 'this.db.transaction', scene: null },
    { id: 'walk', kind: 'walk', label: 'Walk through it', file: P.sheet, line: '<UICoreButton', scene: null },
  ]
  if (step === 'review') return [
    { id: 'path', kind: 'path', label: 'Follow one tap', file: P.sheet, line: "emit('pause', days)", scene: 'ask', src: 'button' },
    { id: 'two-facts', kind: 'finding', label: '"Paused" is stored twice', file: P.service, line: 'tx.insert(commitmentPause)', scene: 'paused', src: 'paused' },
    { id: 'limit', kind: 'finding', label: 'She can pick 30 days', file: P.sheet, line: ':min="1"', scene: 'ask', src: 'stepper' },
    { id: 'explain', kind: 'explain', label: 'Explain it back', file: P.service, line: 'checkPause(now, ask)', scene: 'ask' },
  ]
  if (step === 'rewrite') return WORDS.map((w) => ({ id: w.id, kind: 'word', label: w.file.split('/').pop()!, file: w.file, line: (s.words[w.id] && s.after[w.id]) || w.before.trim(), scene: null }))
  if (step === 'lock') return [
    { id: 'gaps', kind: 'gaps', label: 'What agents finish', file: P.page, line: '- Changes', scene: null },
    { id: 'contracts', kind: 'contracts', label: 'Contracts that get fixed', file: P.rules, line: 'export function checkPause', scene: null },
  ]
  return [{ id: 'build', kind: 'build', label: 'The build', file: P.rules, line: 'now.pausesUsed >=', scene: null }]
}
export function itemDone(x: Item): boolean {
  // An answer that is only pointed at is not given yet.
  const real = s.trying && before ? before : s
  switch (x.kind) {
    case 'question': return !!real.answers[x.id]
    case 'scene': return !!s.scenes[x.id]
    case 'rule': return !!s.rules[x.id]
    case 'connect': return LINKS.every((l) => s.links[l.id] === 'real')
    case 'walk': return WALKS.every((w) => s.walks[w.id])
    case 'path': return TRACE.every((t) => s.traced[t.id])
    case 'finding': return !!real.findings[x.id]
    case 'explain': return s.explainedOk
    case 'word': return !!s.words[x.id]
    case 'build': return s.phase === 'shipped'
    default: return !!s.seen[x.id]
  }
}
/** The screen that goes with an item, or with one answer to it. */
export function shotOf(x: Item, o = s.trying?.id === x.id ? s.trying.o : s.findings[x.id]): Shot {
  if (x.id === 'limit') return o === 'pass' ? { scene: 'ask', n: 99 } : { scene: 'ask', n: 30 }
  return { scene: x.scene, because: x.because, n: x.n }
}

export function useFlowDesk(step: () => StepId, lead = false) {
  const { open, left } = useFlowProto()
  const items = computed(() => itemsOf(step()))
  const i = computed(() => Math.min(s.at[step()] ?? 0, items.value.length - 1))
  const item = computed(() => items.value[i.value]!)
  function show() {
    s.was = null
    s.point = ''
    s.seen[item.value.id] = true
    if (item.value.kind === 'path') s.traced.t1 = true
    open(item.value.file, item.value.line)
  }
  function goTo(n: number) { s.at[step()] = n; show() }
  const nextAt = computed(() => {
    const n = items.value.length
    for (let k = 1; k < n; k++) { const j = (i.value + k) % n; if (!itemDone(items.value[j]!)) return j }
    return i.value + 1 < n && !items.value.every((x) => itemDone(x)) ? i.value + 1 : -1
  })
  const ready = computed(() => !left(step()) && items.value.every((x) => itemDone(x) || s.seen[x.id]))
  if (lead) watch(step, () => { s.at[step()] ??= Math.max(0, items.value.findIndex((x) => !itemDone(x))); show() }, { immediate: true })
  return { items, i, item, goTo, nextAt, ready }
}

/** An element's size, to fit the phones to the room they have. */
export function useFlowBox(el: Ref<HTMLElement | null>) {
  const box = reactive({ w: 0, h: 0 })
  let ro: ResizeObserver | undefined
  onMounted(() => {
    ro = new ResizeObserver(([e]) => { box.w = e!.contentRect.width; box.h = e!.contentRect.height })
    if (el.value) ro.observe(el.value)
  })
  onBeforeUnmount(() => ro?.disconnect())
  return box
}
