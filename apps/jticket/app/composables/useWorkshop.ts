// PROTOTYPE — throwaway. The connected workshop, as the page holds it: what the server says, read every second, and where you are looking.
import { screenOf, type WorkshopItem, type WorkshopNote, type WorkshopStep, type WorkshopView } from '~/utils/workshopTypes'

const API = '/api/prototype/workshop'
const view = shallowRef<WorkshopView | null>(null)
const ui = reactive({ itemId: '', trying: '', chosen: '', version: '', state: '', page: '', file: '', reveal: '', pick: false, notes: [] as WorkshopNote[], error: '', lost: false, busy: false, waiting: false,
  /** The board you opened over the workshop, and what became ready under it. Only you open or close one. */
  board: '' as '' | 'glossary' | 'copy' | 'wiring' | 'around', ready: '',
  /** The queue is open beside the page; `editing` is the message you are changing there, and holds all of it. */
  queue: false, editing: '' })
let users = 0
let clock: Worker | undefined
let reading = false
let last = ''

async function refresh() {
  try {
    const next = await $fetch<WorkshopView>(API)
    const text = JSON.stringify(next)
    if (text !== last) { last = text; view.value = next }
    ui.lost = false
  } catch { ui.lost = true }
}
let beats = 0
async function tick() {
  if (ui.editing && ++beats % 5 === 0) void $fetch(`${API}/hold`, { method: 'POST', body: { id: ui.editing } }).catch(() => {})
  if (reading) return; reading = true; await refresh(); reading = false
}
/** A worker keeps the time: a browser slows a hidden tab's own timers to one a minute, and the sound would come late. */
function start() {
  const url = URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 1000)'], { type: 'text/javascript' }))
  clock = new Worker(url)
  URL.revokeObjectURL(url)
  clock.onmessage = () => void tick()
  void tick()
}

/** This step's, and any question about what the feature does that is open: a note can raise one later on. */
const items = computed(() => view.value?.board.items.filter((i) => i.step === view.value!.step || (i.step === 'grill' && !view.value!.answers[i.id])) ?? [])
const open = computed(() => items.value.filter((i) => !view.value!.answers[i.id]))
/** Words waiting for you: nothing is approved, and no step ends, while there are any. */
const openTerms = computed(() => (view.value?.board.terms ?? []).filter((t) => !view.value!.settled[t.id]))
/** What you sent, by how far it is: what is waiting or under way, else the last that got done. */
const changes = computed(() => {
  const mine = (view.value?.messages ?? []).filter((m) => m.from === 'you')
  const going = mine.filter((m) => m.state !== 'done')
  const last = mine.findLast((m) => m.batch)?.batch
  return going.length ? going : mine.filter((m) => m.batch && m.batch === last)
})
const progress = computed(() => {
  const n = (x: string) => changes.value.filter((m) => m.state === x).length
  return [n('applying') && `Claude is making ${n('applying')} ${n('applying') > 1 ? 'changes' : 'change'}`, n('queued') && `${n('queued')} ${view.value?.held ? 'held' : 'waiting'}`].filter(Boolean).join(', ')
})
const item = computed<WorkshopItem | null>(() => items.value.find((i) => i.id === ui.itemId) ?? null)
const isDesign = computed(() => item.value?.step === 'design')
/** The answer pointed at, else the version looked at, else the one given. */
const optionId = computed(() => ui.trying || (isDesign.value ? ui.version : ui.chosen) || (item.value && view.value?.answers[item.value.id]?.option) || '')
const option = computed(() => item.value?.options.find((o) => o.id === optionId.value))
const screen = computed(() => ui.page || screenOf(item.value, option.value?.id, ui.state) || view.value?.board.screens[0]?.id || '')
// Notes not sent yet survive a reload.
if (import.meta.client) {
  try { ui.notes = JSON.parse(localStorage.getItem('workshop-notes') ?? '[]') } catch { /* none kept */ }
  watch(() => ui.notes, (n) => localStorage.setItem('workshop-notes', JSON.stringify(n)), { deep: true })
}
// What you chose but have not confirmed is let go when you look at another version, or when Claude rewords it under you.
watch(() => ({ at: `${ui.itemId} ${ui.version}`, id: ui.chosen, says: JSON.stringify(item.value?.options.find((o) => o.id === ui.chosen)) }), (n, was) => {
  if (n.at !== was.at || (n.id === was.id && n.says !== was.says)) ui.chosen = ''
})
// A version made since you looked is the one to look at.
watch(() => (isDesign.value ? item.value!.options.length : 0), (n, old) => { if (n && old && n > old) { ui.version = item.value!.options.at(-1)!.id; ui.page = '' } })

/** One call to the server; what goes wrong is said on the page. */
async function call(path: string, body: object = {}, method: 'POST' | 'PUT' = 'POST') {
  ui.busy = true
  ui.error = ''
  try { await $fetch(`${API}/${path}`, { method, body }); await refresh(); return true } catch (e: any) { ui.error = e?.data?.statusMessage || e?.statusMessage || 'That did not work.'; return false } finally { ui.busy = false }
}
function openFile(path: string, reveal = '') { ui.file = path; ui.reveal = reveal }
function goTo(i: WorkshopItem | undefined) {
  if (!i) return
  Object.assign(ui, { itemId: i.id, trying: '', chosen: '', page: '', state: '', version: i.step === 'design' ? (view.value?.answers[i.id]?.option ?? i.options[0]!.id) : '' })
  if (i.file) openFile(i.file, i.find)
}

export function useWorkshop() {
  onMounted(() => { if (!users++) start() })
  onUnmounted(() => { if (!--users) clock?.terminate() })
  return {
    view, ui, items, open, openTerms, changes, progress, item, option, isDesign, screen, call, openFile, goTo, refresh,
    send: (b: { text?: string; item?: string; option?: string; notes?: WorkshopNote[]; make?: 'version' | 'change'; from?: string; file?: string; line?: number }) => call('send', b),
    step: (step: WorkshopStep) => call('step', { step }),
  }
}
