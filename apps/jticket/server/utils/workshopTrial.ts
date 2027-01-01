// PROTOTYPE — throwaway (branch prototype/contract-flow). The workshop page, connected: one Claude session in herdr works in a
// throwaway copy of a codebase, the page types to it, and it puts its questions, screens and replies on the page.
// Sandbox only, and it never reads or writes the jTicket store beyond the one backlog item's words, copied here.
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { appDataFile, suiteRoot } from '@jsuite/data'
import { MIN_VERSIONS, WORKSHOP_STEPS, type WorkshopBoard, type WorkshopChange, type WorkshopItem, type WorkshopMessage, type WorkshopNote, type WorkshopPart, type WorkshopStep, type WorkshopView } from '../../app/utils/workshopTypes'
import { VERDICTS, mapProblems, sameWord, termsProblems, type SettledTerm, type TermCheck, type TermNote, type Verdict, type WorkshopTerm } from '../../app/utils/workshopTerms'
import { wordsProblems, type WorkshopWords } from '../../app/utils/workshopWords'
import { bridgeAgents } from './herdrBridge'
import { createJobTab, ensureHerdrWorkspace, herdrJson, startClaudeIn, submitPrompt, withHerdrLock } from './herdr'
import { IN_SANDBOX, JTICKET_BASE } from './sandbox'
import { newSessionId } from './sessions'

const run = promisify(execFile)
const REPO = process.env.WORKSHOP_REPO ?? ''
const APP = process.env.WORKSHOP_APP ?? 'http://localhost:6147'
const ITEM = process.env.WORKSHOP_ITEM ?? ''
const API = `${JTICKET_BASE}/api/prototype/workshop`
const fail = (statusCode: number, statusMessage: string, data?: unknown) => createError({ statusCode, statusMessage, data })
const errText = (e: any) => String(e?.stderr || e?.statusMessage || e?.message || e).trim().slice(0, 400)

export function assertWorkshop(): void {
  if (!IN_SANDBOX || !REPO || !existsSync(join(REPO, '.git'))) throw fail(404, 'the connected workshop runs only in a sandbox started with WORKSHOP_REPO')
}

// ── State: one small file of the sandbox's data ─────────────────────────────
type Stored = WorkshopMessage & { sent?: string }
interface State {
  base: string
  item: WorkshopView['item']
  step: WorkshopStep
  done: WorkshopStep[]
  board: WorkshopBoard
  answers: WorkshopView['answers']
  messages: Stored[]
  session: { agent: string; paneId: string; id: string; at: string } | null
  problem: string
  /** An undo just happened: the next board may take a seen version away. */
  undid?: boolean
  /** The operator's own words, by line; they win over Claude's. */
  words?: Record<string, string>
  trial?: string
  started?: boolean
  settled?: Record<string, SettledTerm>
  checks?: Record<string, TermCheck>
  termNotes?: TermNote[]
  copyNotes?: TermNote[]
  /** The queue stands still while the operator edits something in it; the page says so again every few seconds. */
  hold?: { id: string; until: number } | null
  /** The second session, which only looks words up. */
  checker?: { agent: string } | null
}
const openTerms = (s: State) => (s.board.terms ?? []).filter((t) => !s.settled?.[t.id])
/** A word is open again; what it was called until now is kept for the confirm. */
function unsettle(s: State, id: string, word: string, means: string) {
  const t = s.board.terms!.find((x) => x.id === id)!
  const old = s.settled?.[id]
  t.was = [...new Set([...(t.was ?? []), ...(old ? [...old.was, old.word] : [])])].filter((w) => !sameWord(w, word))
  Object.assign(t, { word, means })
  if (old) delete s.settled![id]
}
/** From a note until the operator confirms after its answer, Claude may change settled words. */
const reworking = (s: State) => (s.termNotes ?? []).some((n) => !n.done)
const notesOf = (s: State) => [...(s.termNotes ?? []), ...(s.copyNotes ?? [])]
const wordsOf = (s: State): WorkshopWords | null => s.board.words ?? null
const FILE = () => appDataFile('workshop', 'trial.json')
let starting = false
const git = async (...args: string[]) => (await run('git', ['-C', REPO, ...args], { maxBuffer: 20e6 })).stdout

async function fresh(): Promise<State> {
  const found = findByRef(loadStore().projects, ITEM)
  return {
    base: (await git('rev-parse', 'HEAD')).trim(),
    item: { key: found?.key ?? ITEM, title: found?.title ?? '', text: found?.description ?? '' },
    step: 'grill', done: [], board: { items: [], screens: [], files: [], plan: null }, answers: {}, messages: [], session: null, problem: '',
    trial: String(Date.now()), started: false, settled: {}, checks: {}, checker: null,
  }
}
async function load(): Promise<State> {
  if (existsSync(FILE())) return JSON.parse(readFileSync(FILE(), 'utf8'))
  const s = await fresh()
  save(s)
  return s
}
const save = (s: State) => writeFileSync(FILE(), JSON.stringify(s, null, 2))
/** Read, change and write without an await between: nothing else gets in. */
async function change<T>(fn: (s: State) => T): Promise<T> {
  await load()
  const s: State = JSON.parse(readFileSync(FILE(), 'utf8'))
  const out = fn(s)
  save(s)
  return out
}
const message = (s: State, m: Omit<WorkshopMessage, 'id' | 'at' | 'step'>) => s.messages.push({ id: `m${s.messages.length + 1}`, at: new Date().toISOString(), step: s.step, ...m })

// ── Files of the copy ───────────────────────────────────────────────────────
function inRepo(path: string): string {
  const full = resolve(REPO, path)
  const root = realpathSync(REPO)
  const real = existsSync(full) ? realpathSync(full) : join(realpathSync(dirname(full)), full.slice(dirname(full).length))
  if (!path || !real.startsWith(root + sep) || /(^|\/)(\.git|node_modules)(\/|$)/.test(real.slice(root.length)) || /(^|\/)\.env/.test(path)) throw fail(400, `not a file of this copy: ${path}`)
  return real
}
const read = (path: string) => { const f = inRepo(path); if (!existsSync(f)) throw fail(404, `no such file: ${path}`); return readFileSync(f, 'utf8') }

export async function workshopFiles(): Promise<string[]> {
  return [...new Set((await git('ls-files', '-co', '--exclude-standard')).split('\n'))].filter((f) => f && !/\.(png|jpe?g|webp|ico|woff2?|ttf|mp4|lock)$|^(ios|android|infra|public)\//.test(f)).sort()
}
/** The new side's line numbers of a diff, from its hunk headers. */
const addedLines = (diff: string) => [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].flatMap(([, a, n]) => Array.from({ length: n === undefined ? 1 : +n }, (_, i) => +a! + i))
export async function workshopFile(path: string) {
  const text = read(path)
  const s = await load()
  const tracked = (await git('ls-files', '--', path)).trim()
  const all = text.split('\n').map((_, i) => i + 1)
  if (!tracked) return { path, text, added: all, last: all }
  const head = (await git('rev-parse', 'HEAD')).trim()
  return {
    path, text,
    added: addedLines(await git('diff', '-U0', s.base, '--', path)),
    last: head === s.base ? addedLines(await git('diff', '-U0', 'HEAD', '--', path)) : addedLines(await git('diff', '-U0', 'HEAD~1', '--', path)),
  }
}

// ── Changes and undo: one commit each ───────────────────────────────────────
const numstat = (out: string) => out.split('\n').filter(Boolean).map((l) => { const [p, m, path] = l.split('\t'); return { path: path!, plus: +p! || 0, minus: +m! || 0 } })
async function changes(base: string): Promise<WorkshopChange[]> {
  const log = await git('log', '--format=%x1e%H%x1f%s%x1f%cI%x1f%b%x1f', '--numstat', `${base}..HEAD`)
  const rows = log.split('\x1e').filter((x) => x.trim()).map((r) => { const [commit, title, at, body, stat] = r.split('\x1f'); return { commit: commit!.trim(), title: title!, at: at!, body: body!, files: numstat((stat ?? '').trim()) } })
  const undone = new Set(rows.flatMap((r) => [...r.body.matchAll(/This reverts commit (\w{40})/g)].map((m) => m[1]!)))
  return rows.filter((r) => !/This reverts commit/.test(r.body)).map(({ body: _, ...r }) => ({ ...r, undone: undone.has(r.commit) }))
}
async function touched(base: string): Promise<WorkshopView['touched']> {
  const dirty = (await git('status', '--porcelain', '-uall')).split('\n').filter(Boolean).map((l) => l.slice(3))
  const rows = numstat(await git('diff', '--numstat', '--no-renames', base)).map((f) => ({ ...f, unsaved: dirty.includes(f.path) }))
  for (const path of dirty) if (!rows.some((r) => r.path === path)) rows.push({ path, plus: existsSync(join(REPO, path)) ? readFileSync(join(REPO, path), 'utf8').split('\n').length : 0, minus: 0, unsaved: true })
  return rows
}
export async function undoWorkshop() {
  const s = await load()
  if ((await sessionOf(s))?.status === 'working') throw fail(409, 'Claude is still working. Undo once it has finished.')
  if ((await git('status', '--porcelain')).trim()) throw fail(409, 'There are changes Claude has not saved yet, so there is nothing safe to go back to.')
  const last = (await changes(s.base)).find((c) => !c.undone)
  if (!last) throw fail(409, 'There is nothing to undo.')
  await git('revert', '--no-edit', last.commit)
  await change((x) => { x.undid = true; message(x, { from: 'you', text: `Undid "${last.title}"`, toSend: `The operator undid your change "${last.title}" (git revert, already done). Don't make it again unless they ask. Make the page match the code again, in one PUT: if the change added a version, send its design without that version (allowed this once); if it settled an answer, name that item in "reopen"; drop what no longer holds. Then wait.` }) })
  void deliver()
}

// ── The session ─────────────────────────────────────────────────────────────
async function sessionOf(s: State): Promise<WorkshopView['session']> {
  const waiting = s.messages.filter((m) => m.toSend).length
  if (starting) return { agent: '', status: 'starting', doing: '', waiting }
  if (!s.session) return null
  const a = (await bridgeAgents().catch(() => [])).find((x) => x.name === s.session!.agent)
  if (!a) return { agent: s.session.agent, status: 'gone', doing: '', waiting }
  return { agent: a.name, status: a.agent_status === 'working' ? 'working' : a.agent_status === 'blocked' ? 'asking' : 'idle', doing: a.terminal_title_stripped ?? '', waiting }
}

export async function startWorkshop() {
  if (starting) throw fail(409, 'it is starting already')
  const s = await load()
  const live = await sessionOf(s)
  if (live && live.status !== 'gone') throw fail(409, 'Claude is connected already')
  starting = true
  const again = s.messages.length > 0
  void withHerdrLock(async () => {
    const { workspaceId, freshTab } = await ensureHerdrWorkspace('workshop trial', REPO)
    const { paneId } = freshTab ?? (await createJobTab(workspaceId, 'workshop', REPO))
    const id = newSessionId()
    const agent = await startClaudeIn(paneId, 'workshop', `Run: curl -s ${API}/brief and follow what it says. You are working on a feature together with the operator, who sees your work on a page.${again ? ` The session before you is gone: curl -s ${API} shows where it got to; go on from there.` : ''}`, { args: ['--session-id', id, '--model', 'claude-opus-5-6', '--effort', 'medium'], cwd: REPO })
    await change((x) => { x.session = { agent, paneId, id, at: new Date().toISOString() }; x.problem = ''; for (const m of x.messages) if (m.state === 'applying') Object.assign(m, { toSend: m.sent, state: undefined }) })
  }).catch((e) => change((x) => { x.problem = `Claude could not be started: ${errText(e)}` })).finally(() => { starting = false })
}

let delivering = false
const heldOf = (s: State) => (s.hold && s.hold.until > Date.now() ? s.hold.id : '')
/** The message as Claude gets it, with the words as they are now. */
const spoken = (m: Stored) => (m.toSend ?? '').replace(/\{\{(\d+)(?:\|([^}]*))?\}\}/g, (_, k, before) => { const t = m.parts?.[+k]?.text; return t ? `${before ?? ''}${t}` : '' })
/** Quiet: idle for this long. Between two things it does, Claude looks idle for a moment. */
const QUIET_MS = 3000
/** The queue. What the operator sends waits until Claude is quiet, then goes over as one message; once Claude has worked on it and is
 *  quiet again, it is done. Never typed into a question Claude is asking in its terminal. */
async function deliver() {
  if (delivering || starting) return
  delivering = true
  let quiet = 0
  let worked = false
  let taken: string[] = []
  try {
    for (;;) {
      const s = await load()
      const queued = s.messages.filter((m) => m.toSend)
      const going = s.messages.filter((m) => m.state === 'applying')
      if (!queued.length && !going.length) return
      const session = await sessionOf(s)
      if (!session || !['idle', 'working'].includes(session.status)) return
      if (session.status === 'working') { worked = true; quiet = 0 } else quiet ||= Date.now()
      const still = quiet ? Date.now() - quiet : 0
      if (going.length && still >= (worked ? QUIET_MS : 20_000)) {
        await change((x) => { for (const m of x.messages) if (m.state === 'applying') m.state = 'done' })
        continue
      }
      if (!going.length && still >= QUIET_MS && !heldOf(s)) {
        // Taken out of the queue first, so that nothing can be edited while it is typed.
        const ids = await change((x) => {
          if (heldOf(x)) return []
          const next = x.messages.filter((m) => m.toSend)
          for (const m of next) Object.assign(m, { sent: spoken(m), toSend: '', state: 'applying', batch: next[0]!.id })
          return next.map((m) => m.id)
        })
        if (!ids.length) continue
        taken = ids
        const words = (await workshopMessage(ids[0]!)).replace(/\s+/g, ' ')
        const read = `curl -s '${API}/message?id=${ids.join(',')}'`
        await submitPrompt(session.agent, ids.length > 1
          ? `The operator sent ${ids.length} changes while you worked. Read all of them first: ${read}. Then do them together in this turn; where two clash, the later one wins. End your turn only when every one is done: the page then tells the operator so.`
          : words.length < 600 ? words : `${words.slice(0, 200)}… This message is cut: read all of it with ${read}`)
        taken = []
        await change((x) => { x.problem = '' })
        worked = false
        quiet = 0
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
  } catch (e) {
    await change((x) => { for (const m of x.messages) if (taken.includes(m.id)) Object.assign(m, { toSend: m.sent, state: undefined, parts: undefined }); x.problem = `Your changes have not reached Claude yet: ${errText(e)}` })
  } finally { delivering = false }
}
const stateOf = (m: Stored | undefined) => (m?.toSend ? 'queued' as const : m?.state === 'applying' ? 'applying' as const : 'done' as const)
/** A note as the page shows it: what Claude says about it only once it is done. */
const noteView = (s: State, n: TermNote): TermNote => { const state = stateOf(s.messages.find((m) => m.id === n.message)); return { ...n, state, ...(state !== 'done' && { says: undefined, changed: undefined }) } }

export async function workshopMessage(id: string) {
  const ids = id.split(',')
  const found = (await load()).messages.filter((x) => ids.includes(x.id)).map((m) => spoken(m) || m.sent || '')
  if (!found.length) throw fail(404, 'no such message')
  return found.length === 1 ? found[0]! : found.map((t, k) => `## ${k + 1} of ${found.length}\n\n${t}`).join('\n\n')
}

export async function showTerminal() {
  const s = await load()
  if (!s.session) throw fail(409, 'Claude is not connected')
  return { command: 'herdr session attach jsuite-sandbox', screen: String((await herdrJson<any>(['agent', 'read', s.session.agent, '--source', 'visible']).catch(() => null))?.result?.read?.text ?? '') }
}

// ── What the page sends ─────────────────────────────────────────────────────
const isStep = (x: unknown): x is WorkshopStep => WORKSHOP_STEPS.some((s) => s.id === x)
const name = (e: WorkshopNote['element']) => e.text || e.label || e.testid || e.tag
const where = ({ element: e, version }: WorkshopNote) => `${version ? `version ${version}, ` : ''}the ${e.testid ? `element with data-testid "${e.testid}"` : `<${e.tag}>`}${e.text ? ` showing "${e.text}"` : e.label ? ` labelled "${e.label}"` : ''} on ${e.screen}, drawn by ${e.files[0] ?? 'an unknown file'}${e.files[1] ? ` inside ${e.files.slice(1, 4).join(', ')}` : ''}`

/** `make` is a design's way on without approving it: another version, or a change to the one looked at. */
export async function sendWorkshop(b: { text?: string; item?: string; option?: string; notes?: WorkshopNote[]; make?: 'version' | 'change'; from?: string; file?: string; line?: number }) {
  const text = String(b.text ?? '').trim().slice(0, 4000)
  const notes = (Array.isArray(b.notes) ? b.notes : []).filter((n) => n?.text?.trim() && n.element).slice(0, 30)
  await change((s) => {
    const item = s.board.items.find((i) => i.id === b.item)
    const option = item?.options.find((o) => o.id === b.option)
    if (b.option && !option) throw fail(400, 'no such answer')
    if (option && item!.step === 'design' && openTerms(s).length) throw fail(409, 'Confirm the glossary before you approve a design.')
    if (!text && !option && !notes.length && b.make !== 'version') throw fail(400, 'nothing to send')
    const about = item?.title ?? ''
    const stepName = WORKSHOP_STEPS.find((x) => x.id === (item?.step ?? s.step))!.label
    const pageOf = (n: WorkshopNote) => s.board.screens.find((x) => x.id.split('?')[0] === n.element.screen.split('?')[0])?.label ?? about
    const own: WorkshopPart = { where: stepName, thing: about, text, optional: !!option || b.make === 'version' || notes.length > 0, ...(item && option && { sync: `answer:${item.id}` }) }
    const parts: WorkshopPart[] = [own, ...notes.map((n, k) => ({ where: [stepName, pageOf(n), n.version && `Version ${n.version.toUpperCase()}`].filter(Boolean).join(' · '), thing: name(n.element), text: n.text.trim(), note: k }))]
    const listed = notes.length ? ` Their notes: ${notes.map((n, k) => `(${k + 1}) on ${where(n)}: "{{${k + 1}}}"`).join('; ')}.` : ''
    const shown = notes.map((n) => ({ on: `${n.version ? `${n.version.toUpperCase()}, ` : ''}${name(n.element)}`, text: n.text.trim() }))
    const said = '{{0| They say: }}'
    const put = (lead: string, toSend: string, more: Partial<Stored> = {}) => message(s, { from: 'you', about: about || undefined, notes: shown, lead, parts, loose: true, text: [lead, text].filter(Boolean).join('. '), toSend, ...more })
    if (item && option) {
      const old = s.answers[item.id]
      s.answers[item.id] = { option: option.id, label: option.label, text, at: new Date().toISOString() }
      const verb = item.step === 'design' ? 'approved' : old ? `changed their answer (it was "${old.label}") on` : 'answered'
      put(item.step === 'design' ? `Approved ${option.label}` : option.label, `The operator ${verb} item ${item.id}, "${item.title}": ${option.id}, "${option.label}".${said}${listed}${option.edit ? ` This answer's edit is not applied yet.` : ''}`, { undo: { item: item.id, was: old ?? null } })
    } else if (item && b.make) {
      const from = item.options.find((o) => o.id === b.from)
      const was = s.answers[item.id] ?? null
      if (b.make === 'version') delete s.answers[item.id]
      put(b.make === 'version' ? 'Make another version' : `Change ${from?.label ?? 'this version'}`, `${b.make === 'version' ? `The operator wants ANOTHER VERSION of design ${item.id}, "${item.title}", looking at version ${from?.id}: add it as a new option and keep the others.` : `The operator wants version ${from?.id} of design ${item.id}, "${item.title}", CHANGED in place.`}${said}${listed}`, b.make === 'version' ? { undo: { item: item.id, was } } : {})
    } else if (b.file && b.line) {
      let code = ''
      try { code = read(b.file).split('\n')[b.line - 1]?.trim() ?? '' } catch { /* gone since */ }
      Object.assign(own, { where: `Code · ${b.file}, line ${b.line}`, thing: code })
      put('', `About ${b.file} line ${b.line}, the operator says: {{0}}`, { about: `${b.file.split('/').pop()} line ${b.line}` })
    } else {
      put('', `${item ? `With item ${item.id}, "${item.title}", open and not settled by this, the operator writes.` : 'The operator writes.'}${said}${listed}`)
    }
  })
  void deliver()
}

// ── The glossary ────────────────────────────────────────────────────────────
/** The operator confirms words: new ones, and changes to settled ones. They hold everywhere from then on. */
export async function glossaryWorkshop(terms: unknown) {
  await change((s) => {
    const given = Object.entries((terms && typeof terms === 'object' ? terms : {}) as Record<string, { word?: unknown; means?: unknown }>).map(([id, t]) => ({ old: s.board.terms?.find((x) => x.id === id), word: String(t?.word ?? '').trim(), means: String(t?.means ?? '').trim() }))
    if (!given.length || given.some((g) => !g.old || !g.word || !g.means || g.word.length > 60 || g.means.length > 400)) throw fail(400, 'Every word needs a meaning.')
    const now = given.map((g) => ({ ...g, old: g.old!, before: s.settled?.[g.old!.id] }))
    const others = (s.board.terms ?? []).filter((t) => !now.some((n) => n.old.id === t.id)).map((t) => s.settled?.[t.id]?.word ?? t.word)
    const clash = now.find((n, i) => others.some((o) => sameWord(o, n.word)) || now.some((m, k) => k !== i && sameWord(m.word, n.word)))
    if (clash) throw fail(400, `Two things are called "${clash.word}".`)
    s.settled = { ...s.settled, ...Object.fromEntries(now.map((n) => {
      const last = n.before?.word ?? n.old.word
      return [n.old.id, { word: n.word, means: n.means, was: [...new Set([...(n.old.was ?? []), ...(n.before?.was ?? []), ...(sameWord(last, n.word) ? [] : [last])])], at: new Date().toISOString() }]
    })) }
    for (const n of s.termNotes ?? []) if (noteView(s, n).state === 'done') n.done = true
    const line = (n: (typeof now)[number], k: number) => { const t = s.settled![n.old.id]!; return `(${k + 1}) ${n.old.id}: "${t.word}"${t.was.length ? `, no longer "${t.was.join('", "')}"` : ''}: {{${k}}}` }
    message(s, {
      from: 'you', about: 'The glossary', text: `Confirmed ${now.length} ${now.length > 1 ? 'words' : 'word'}`, notes: now.map((n) => ({ on: n.word, text: n.means })),
      parts: now.map((n, k) => ({ where: 'Glossary', thing: n.word, text: n.means, sync: `term:${n.old.id}`, note: k })),
      toSend: `The operator confirmed these words of the glossary: ${now.map(line).join('; ')}. They hold from now on, everywhere: screens, copy, code names, the contract, tests, the map and the tickets, and no other word is used for the same thing. Write them into the codebase's GLOSSARY.md. Where this feature, or anything you have put on the page, still says an old word, change it. Uses OUTSIDE this feature you leave as they are now and keep a list of: each becomes work in the build plan. Commit, and put up the copy if this is the design step and it is not up yet.`,
    })
  })
  void deliver()
}

/** The operator says something about a word, or the whole list. The word opens again, and Claude reworks the list to fit. */
export async function noteWorkshop(b: { term?: string; text?: string; word?: string; means?: string }) {
  const text = String(b.text ?? '').trim().slice(0, 2000)
  await change((s) => {
    const t = s.board.terms?.find((x) => x.id === b.term)
    if (!text || (b.term && !t)) throw fail(400, 'Write the note first.')
    if (t) unsettle(s, t.id, String(b.word ?? '').trim().slice(0, 60) || s.settled?.[t.id]?.word || t.word, String(b.means ?? '').trim().slice(0, 400) || s.settled?.[t.id]?.means || t.means)
    const id = `n${(s.termNotes?.length ?? 0) + 1}`
    s.termNotes = [...(s.termNotes ?? []), { id, term: t?.id ?? '', on: t?.word ?? 'The whole list', text, at: new Date().toISOString() }]
    message(s, {
      from: 'you', about: t ? `The word ${t.word}` : 'The glossary', text, loose: true, parts: [{ where: 'Glossary', thing: t ? `${t.word}: ${t.means}` : 'The whole list', text, sync: `note:${id}` }],
      toSend: `The operator wrote note ${id} on the glossary, about ${t ? `${t.id}, "${t.word}" (${t.means})` : 'the whole list'}: "{{0}}". ${t ? 'That word is open again. ' : ''}Do this before anything else: rework the glossary to fit, in one PUT to ${API}/board. "terms": every term this changes, whole, with the id it has; until they confirm again you may change settled ones too. Where one word now covers another, give the one that stays "replaces":["<id of the other>"] and name the other in "drop". Always "noted":[{"note":"${id}","says":"<one or two short plain sentences: what you changed, or why nothing>"}]. They read it beside the word and confirm again. Until then change no code, screen or GLOSSARY.md for it. `,
    })
    s.termNotes.at(-1)!.message = s.messages.at(-1)!.id
  })
  void deliver()
}

/** Ask the second session about a word. It only reads; its answer comes back through `checkedWorkshop`. */
export async function checkWorkshop(b: { id?: string; word?: string; means?: string }) {
  const word = String(b.word ?? '').trim().slice(0, 60)
  const means = String(b.means ?? '').trim().slice(0, 400)
  await change((s) => {
    if (!word || !s.board.terms?.some((t) => t.id === b.id)) throw fail(400, 'no such word')
    s.checks = { ...s.checks, [b.id!]: { word, means, status: 'checking', says: '', places: [], suggest: [], at: new Date().toISOString() } }
  })
  void deliverChecks()
}
let checking = false
async function deliverChecks() {
  if (checking) return
  checking = true
  let id = ''
  try {
    for (;;) {
      const s = await load()
      const next = Object.entries(s.checks ?? {}).find(([, c]) => c.status === 'checking' && !c.sent)
      if (!next) return
      id = next[0]
      const c = next[1]
      const ask = `Look up one word. id: ${id}. Word: "${c.word}". Meant here as: ${c.means.replace(/\s+/g, ' ').slice(0, 300)} How to do it: curl -s ${API}/checker`
      const live = s.checker && (await bridgeAgents().catch(() => [])).some((a) => a.name === s.checker!.agent)
      if (live) await submitPrompt(s.checker!.agent, ask)
      else {
        await withHerdrLock(async () => {
          const { workspaceId, freshTab } = await ensureHerdrWorkspace('workshop trial', REPO)
          const { paneId } = freshTab ?? (await createJobTab(workspaceId, 'words', REPO))
          const agent = await startClaudeIn(paneId, 'words', ask, { args: ['--session-id', newSessionId(), '--model', 'claude-sonnet-5-6', '--effort', 'low', '--disallowedTools', 'Edit,Write,NotebookEdit'], cwd: REPO })
          await change((x) => { x.checker = { agent } })
        })
      }
      await change((x) => { const k = x.checks?.[id]; if (k?.word === c.word) k.sent = true })
    }
  } catch (e) {
    await change((x) => { const k = x.checks?.[id]; if (k) Object.assign(k, { status: 'failed', says: errText(e) }) })
  } finally { checking = false }
}
export async function checkedWorkshop(b: { id?: string; word?: string; verdict?: string; says?: string; places?: TermCheck['places']; suggest?: string[] }) {
  return change((s) => {
    const c = s.checks?.[b.id ?? '']
    if (!c) throw fail(400, `no check is out for id "${b.id}"`)
    if (!sameWord(c.word, String(b.word ?? ''))) return { ok: false, note: `the operator is asking about "${c.word}" now; this answer was for another word and was dropped` }
    if (!VERDICTS.includes(b.verdict as Verdict) || !b.says?.trim()) throw fail(400, `verdict (${VERDICTS.join(', ')}) and says are required`)
    if (b.verdict !== 'free' && !b.places?.length) throw fail(400, 'a word that is not free needs places: [{what, where}]')
    Object.assign(c, { status: b.verdict, says: b.says.trim().slice(0, 400), places: (b.places ?? []).slice(0, 5).map((p) => ({ what: String(p?.what ?? '').slice(0, 160), where: String(p?.where ?? '').slice(0, 200) })), suggest: (b.suggest ?? []).map(String).slice(0, 3) })
    return { ok: true }
  })
}
export const checkerBrief = () => readFileSync(join(suiteRoot(), 'apps/jticket/prototype/words-brief.md'), 'utf8').replaceAll('{API}', API).replaceAll('{REPO}', REPO)
/** The answers as the page shows them: one nobody is working on any more has failed. */
async function checksOf(s: State): Promise<Record<string, TermCheck>> {
  const all = s.checks ?? {}
  if (!Object.values(all).some((c) => c.status === 'checking')) return all
  if (Object.values(all).some((c) => c.status === 'checking' && !c.sent)) { void deliverChecks(); return all }
  const at = (await bridgeAgents().catch(() => null))?.find((a) => a.name === s.checker?.agent)
  return Object.fromEntries(Object.entries(all).map(([id, c]) => [id, c.status === 'checking' && at?.agent_status !== 'working' && Date.now() - +new Date(c.at) > 60_000 ? { ...c, status: 'failed' as const, says: 'No answer came back.' } : c]))
}

/** Something on the map looked wrong to the operator: it becomes an Architecture question. */
export async function raiseWorkshop(b: { scene?: string; text?: string }) {
  await change((s) => {
    const x = s.board.map?.scenes.find((y) => y.id === b.scene)
    if (!x) throw fail(400, 'no such scene')
    const text = String(b.text ?? '').trim().slice(0, 2000)
    message(s, { from: 'you', about: x.title, lead: 'This looks wrong to me', loose: true, parts: [{ where: `Around it · ${x.title}`, thing: x.ending, text, optional: true }], text: ['This looks wrong to me', text].filter(Boolean).join('. '), toSend: `On the map, in scene ${x.id}, "${x.title}", the operator thinks this ending is wrong: "${x.ending}"{{0| They say: }} Check it against the code, and put it up as an item of step "review" with options, what happens today among them. Change no code until they answer.` })
  })
  void deliver()
}
export async function beginWorkshop() {
  await change((s) => { if (!s.board.items.length) throw fail(409, 'Claude is not ready yet.'); s.started = true })
}

/** The operator's words: stored, and one message that names each line, what it said and what it says now. */
export async function wordsWorkshop(lines: unknown) {
  await change((s) => {
    const all = (wordsOf(s)?.places ?? []).flatMap((p) => p.lines.map((l) => ({ ...l, place: p.label })))
    const said = Object.entries((lines && typeof lines === 'object' ? lines : {}) as Record<string, unknown>).map(([id, t]) => ({ line: all.find((l) => l.id === id), text: typeof t === 'string' ? t.trim() : '' }))
    if (!said.length || said.some((x) => !x.line || !x.text || x.text.length > 400)) throw fail(400, 'Every line needs words, 400 letters at most.')
    const now = said.map(({ line, text }) => ({ line: line!, text, was: s.words?.[line!.id] ?? line!.text }))
    s.words = { ...s.words, ...Object.fromEntries(now.map((x) => [x.line.id, x.text])) }
    for (const n of s.copyNotes ?? []) if (noteView(s, n).state === 'done') n.done = true
    message(s, {
      from: 'you', about: 'The copy', text: `Use my copy (${now.length})`, notes: now.map((x) => ({ on: `${x.line.place}, ${x.line.when}`, text: x.text })),
      parts: now.map((x, k) => ({ where: `Copy · ${x.line.place}, ${x.line.when}`, thing: x.was, text: x.text, names: 'both', sync: `line:${x.line.id}`, note: k })),
      toSend: `The operator wrote these words themselves: ${now.map((x, k) => `(${k + 1}) ${x.line.place}, ${x.line.role} "${x.line.when}": was "${x.was}", now "{{${k}}}"`).join('; ')}. The parts in braces are names the code fills in. Use their words exactly as written. Where a design or the code says the old ones, change it, with its stories and specs, in every version that shows that line; a design you have not drawn yet gets them when you draw it. If one breaks a rule already settled or does not fit its place, still use it, and say so in one sentence. This approves nothing and moves no step on.`,
    })
  })
  void deliver()
}

/** The operator says something about a line of the copy, or all of it. It may change what the feature does, not only how it says it. */
export async function copyNoteWorkshop(b: { line?: string; text?: string; now?: string }) {
  const text = String(b.text ?? '').trim().slice(0, 2000)
  await change((s) => {
    const place = wordsOf(s)?.places.find((p) => p.lines.some((l) => l.id === b.line))
    const line = place?.lines.find((l) => l.id === b.line)
    if (!text || !wordsOf(s) || (b.line && !line)) throw fail(400, 'Write the note first.')
    const typed = String(b.now ?? '').trim().slice(0, 400)
    if (line && typed && typed !== (s.words?.[line.id] ?? line.text)) s.words = { ...s.words, [line.id]: typed }
    const id = `c${(s.copyNotes?.length ?? 0) + 1}`
    const on = line ? `${place!.label}, ${line.when}` : 'All of the copy'
    s.copyNotes = [...(s.copyNotes ?? []), { id, term: line?.id ?? '', on, text, at: new Date().toISOString() }]
    message(s, {
      from: 'you', about: on, text, loose: true, parts: [{ where: `Copy · ${on}`, thing: line ? (s.words?.[line.id] ?? line.text) : 'All of the copy', names: 'thing', text, sync: `note:${id}` }],
      toSend: `The operator wrote note ${id} on the copy, about ${line ? `line ${line.id} (${on}), which reads "${s.words?.[line.id] ?? line.text}"` : 'all of it'}: "{{0}}". Work out first whether it is about the words only, or about what the feature does. If it changes what the feature does: change the rule, its code and its specs, and every page and design state that showed the old one; and where it goes against an earlier answer, send that item again with an option that says what they want now. Do what they said and no more: a decision it raises that only they can make goes up as an item of step "grill", which they see in any step, and until they answer you build your recommended option. If you can't tell what they mean, change nothing and ask in "says". Then one PUT to ${API}/board: "words", all of them as they should be now (a line you change here replaces the operator's own; leave the others alone); the items; an approved design that now looks different, by id, in "reopen"; and always "noted":[{"note":"${id}","says":"<one or two short plain sentences: what is different now, or your question>","answers":[{"item":"<id of the earlier item>","option":"<id of the option it has now>"}]}], with "answers" left out when no earlier answer changes. Commit, and put up the copy if this is the design step and it is not up yet.`,
    })
    s.copyNotes.at(-1)!.message = s.messages.at(-1)!.id
  })
  void deliver()
}

// ── The queue, as the operator edits it ─────────────────────────────────────
const HOLD_MS = 30_000
const waitingOne = (s: State, id: unknown) => { const m = s.messages.find((x) => x.id === id); if (!m?.toSend) throw fail(409, 'Claude has this already. Send a new note to change it.'); return m }
/** Editing one holds all of them. The page repeats this while it lasts, so a closed page does not hold the queue for good. */
export async function holdWorkshop(b: { id?: string }) {
  await change((s) => { s.hold = b.id ? { id: waitingOne(s, b.id).id, until: Date.now() + HOLD_MS } : null })
  void deliver()
}
/** New words for a waiting message, in everything that holds them. */
export async function editWorkshop(b: { id?: string; texts?: unknown }) {
  await change((s) => {
    const m = waitingOne(s, b.id)
    const texts = Array.isArray(b.texts) ? b.texts.map((t) => String(t ?? '').trim().slice(0, 4000)) : []
    if (!m.parts || texts.length !== m.parts.length) throw fail(400, 'This one can’t be edited.')
    if (m.parts.some((p, k) => !p.optional && !texts[k])) throw fail(400, 'This can’t be empty.')
    const later = s.messages.slice(s.messages.indexOf(m) + 1).flatMap((x) => x.parts ?? [])
    m.parts.forEach((p, k) => {
      const text = texts[k]!
      p.text = text
      if (p.note !== undefined && m.notes?.[p.note]) m.notes[p.note]!.text = text
      const [kind, id] = (p.sync ?? '').split(/:(.*)/) as [string, string]
      if (!p.sync || later.some((x) => x.sync === p.sync)) return
      if (kind === 'answer' && s.answers[id]) s.answers[id]!.text = text
      if (kind === 'term' && s.settled?.[id]) s.settled[id]!.means = text
      if (kind === 'line') s.words = { ...s.words, [id]: text }
      const n = kind === 'note' && notesOf(s).find((x) => x.id === id)
      if (n) n.text = text
    })
    if (m.parts[0]!.note === undefined) m.text = [m.lead, m.parts[0]!.text].filter(Boolean).join('. ')
    s.hold = null
  })
  void deliver()
}
/** Take one out before Claude gets it. An answer goes back to what it was. */
export async function dropWorkshop(b: { id?: string }) {
  await change((s) => {
    const m = waitingOne(s, b.id)
    if (!m.loose) throw fail(409, 'This one can’t be taken out.')
    const later = s.messages.slice(s.messages.indexOf(m) + 1)
    if (m.undo && !later.some((x) => x.undo?.item === m.undo!.item && !x.dropped)) { if (m.undo.was) s.answers[m.undo.item] = m.undo.was; else delete s.answers[m.undo.item] }
    for (const p of m.parts ?? []) { const n = notesOf(s).find((x) => `note:${x.id}` === p.sync); if (n) n.done = true }
    Object.assign(m, { dropped: true, toSend: '' })
    if (s.hold?.id === m.id) s.hold = null
  })
  void deliver()
}

export async function stepWorkshop(step: unknown) {
  if (!isStep(step)) throw fail(400, 'no such step')
  await change((s) => {
    const order = WORKSHOP_STEPS.map((x) => x.id)
    const on = order.indexOf(step) > order.indexOf(s.step)
    const unapproved = s.board.items.filter((i) => i.step === 'design' && !s.answers[i.id])
    if (on && s.step === 'design' && (unapproved.length || !s.board.items.some((i) => i.step === 'design'))) throw fail(409, 'Approve a version of every design first.')
    if (on && s.step !== 'grill' && openTerms(s).length) throw fail(409, 'Settle the new words first.')
    if (on && !s.done.includes(s.step)) s.done.push(s.step)
    s.step = step
    message(s, { from: 'you', text: `${on ? 'On to' : 'Back to'} ${WORKSHOP_STEPS.find((x) => x.id === step)!.label}`, toSend: `The operator moved ${on ? 'on' : 'back'} to step "${step}". Do that step now as the brief says.` })
  })
  void deliver()
}

export async function writeWorkshop(path: string, text: unknown) {
  if (typeof text !== 'string') throw fail(400, 'text is required')
  if (read(path) === text) return
  writeFileSync(inRepo(path), text)
  const name = path.split('/').pop()
  const title = `Operator edited ${name}`
  let refused = ''
  try { await git('add', '--', path); await git('commit', '-m', title, '--', path) } catch (e) { refused = errText(e) }
  await change((s) => message(s, { from: 'you', text: `Edited ${name}`, toSend: `The operator edited ${path} by hand ${refused ? `but the commit hook refused it, so it is not committed (${refused.slice(-300)}). Fix that and commit it` : `(committed as "${title}"; see git show)`}. Keep their change. Say if it breaks something, fix what else it needs, then wait.` }))
  void deliver()
}

// ── What the session sends ──────────────────────────────────────────────────
export async function sayWorkshop(text: unknown) {
  const t = String(text ?? '').trim()
  if (!t) throw fail(400, 'text is required')
  await change((s) => message(s, { from: 'claude', text: t.slice(0, 2000) }))
}

/** Why `screen` can't be framed; '' when it can. */
function pageProblem(screen: string): string {
  const slug = /^\/jticket\/([a-z0-9-]+)(\?[\w=&-]*)?$/.exec(screen)?.[1]
  if (!slug) return `"${screen}" must look like /jticket/<design>?v=a`
  return existsSync(join(REPO, `app/pages/jticket/${slug}.vue`)) ? '' : `there is no app/pages/jticket/${slug}.vue`
}

/** Items, screens and files are added or replaced by id; `drop` takes ids away. Nothing is stored when something is wrong. */
export async function putBoard(b: Partial<WorkshopBoard> & { drop?: string[]; reopen?: string[]; noted?: Array<{ note: string; says: string; answers?: Array<{ item: string; option: string }> }> }) {
  const problems: string[] = []
  const before = await load()
  const list = <T>(x: unknown, name: string): T[] => { if (x === undefined) return []; if (Array.isArray(x)) return x; problems.push(`${name} must be a list`); return [] }
  const items = list<WorkshopItem>(b.items, 'items')
  const screens = list<WorkshopBoard['screens'][number]>(b.screens, 'screens')
  const files = list<WorkshopBoard['files'][number]>(b.files, 'files')
  const terms = list<WorkshopTerm>(b.terms, 'terms')
  const has = (path: string, find: string | undefined, at: string, once = false) => {
    try {
      const n = find ? read(path).split(find).length - 1 : 1
      if (!n) problems.push(`${at}: "${find!.slice(0, 80)}" is not in ${path}`)
      if (once && n > 1) problems.push(`${at}: edit.find is in ${path} ${n} times, make it longer`)
    } catch (e) { problems.push(`${at}: ${errText(e)}`) }
  }
  const wanted = new Map<string, string>()
  for (const i of items) {
    const at = `item ${i?.id ?? '?'}`
    if (!i?.id || !i.title || !i.story) problems.push(`${at}: id, title and story are required`)
    if (!isStep(i?.step)) problems.push(`${at}: step must be one of ${WORKSHOP_STEPS.map((x) => x.id).join(', ')}`)
    const design = i?.step === 'design'
    if (!Array.isArray(i?.options) || !i.options.length || i.options.length > (design ? 8 : 4)) { problems.push(`${at}: 1 to ${design ? 8 : 4} options`); continue }
    if (design && !i.page) problems.push(`${at}: a design needs page, "/jticket/<design>"`)
    if (design && i.options.length < MIN_VERSIONS) problems.push(`${at}: a design needs at least ${MIN_VERSIONS} versions to choose from`)
    const gone = design && !before.undid ? (before.board.items.find((x) => x.id === i.id)?.options ?? []).filter((o) => !i.options.some((n) => n.id === o.id)) : []
    if (gone.length) problems.push(`${at}: keep the versions the operator has seen (${gone.map((o) => o.id).join(', ')} missing)`)
    if (i.page) wanted.set(i.page, at)
    if (i.options.some((o) => !o.id || !o.label || !o.then)) problems.push(`${at}: every option needs id, label and then`)
    if (new Set(i.options.map((o) => o.id)).size !== i.options.length) problems.push(`${at}: two options share an id`)
    if (i.options.length > 1 && i.options.filter((o) => o.rec).length !== 1) problems.push(`${at}: recommend exactly one option`)
    if (i.file) has(i.file, i.find, at)
    if (i.screen) wanted.set(i.screen, at)
    for (const o of i.options) {
      if (o.screen) wanted.set(o.screen, `${at}, option ${o.id}`)
      if (o.edit) has(o.edit.file, o.edit.find, `${at}, option ${o.id}`, true)
    }
  }
  for (const x of screens) { if (!x?.id || !x.label) problems.push('a screen needs id (its page) and label'); else wanted.set(x.id, `screen ${x.label}`) }
  for (const f of files) { if (!f?.path || !f.layer || !f.why) problems.push('a file needs path, layer and why'); else has(f.path, undefined, 'files') }
  if (b.words) problems.push(...wordsProblems(b.words))
  const rework = reworking(before)
  const noted = Array.isArray(b.noted) ? b.noted : []
  problems.push(...termsProblems(terms, (before.board.terms ?? []).filter((t) => !b.drop?.includes(t.id)), before.settled ?? {}, rework))
  for (const t of terms) for (const id of t?.replaces ?? []) if (!b.drop?.includes(id) || !before.board.terms?.some((x) => x.id === id)) problems.push(`term ${t.id}: replaces "${id}" must be another term, named in drop too`)
  for (const n of noted) {
    if (!n?.says?.trim() || !notesOf(before).some((x) => x.id === n.note)) problems.push(`noted "${n?.note}": note must be the id of a note the operator wrote, with says`)
    for (const a of n?.answers ?? []) {
      const i = items.find((x) => x?.id === a.item) ?? before.board.items.find((x) => x.id === a.item)
      if (!i || i.step === 'design' || !i.options?.some((o) => o.id === a.option)) problems.push(`noted ${n.note}: answers needs the id of a question and of one of its options, not "${a.item}", "${a.option}"`)
    }
  }
  if (b.words) for (const n of before.copyNotes ?? []) if (!n.says && noteView(before, n).state === 'applying' && !noted.some((x) => x?.note === n.id)) problems.push(`the operator's note ${n.id} on ${n.on} has no answer yet ("${n.text}"): add "noted":[{"note":"${n.id}","says":"…"}]`)
  if (terms.length) for (const n of before.termNotes ?? []) if (!n.says && noteView(before, n).state === 'applying' && !noted.some((x) => x?.note === n.id)) problems.push(`the operator's note ${n.id} on ${n.on} has no answer yet ("${n.text}"): add "noted":[{"note":"${n.id}","says":"…"}]`)
  const held = (b.drop ?? []).filter((id) => before.settled?.[id] && !(rework && terms.some((t) => t?.replaces?.includes(id))))
  if (held.length) problems.push(`the operator settled ${held.join(', ')}: a settled word can't be dropped`)
  if (b.map) problems.push(...mapProblems(b.map))
  for (const n of b.map?.nodes ?? []) if (n.file) has(n.file, undefined, `map, node ${n.id}`)
  if (items.some((i) => i?.step === 'design') && !terms.length && !before.board.terms?.length) problems.push('put up the terms before the first design: the operator settles the glossary while you draw')
  if (items.some((i) => i?.step === 'review') && !b.map && !before.board.map) problems.push('put up the map before the first stop of the review')
  if (b.plan) {
    const p = b.plan
    if (!p.summary || !Array.isArray(p.contract) || !Array.isArray(p.tickets) || !p.tickets.length) problems.push('plan needs summary, contract and tickets')
    else {
      const ids = p.tickets.map((t) => t.id)
      for (const id of Object.keys(before.settled ?? {})) { const w = p.words?.find((x) => x.term === id); if (!w || (!w.none && !ids.includes(w.ticket ?? ''))) problems.push(`plan.words: settled word ${id} needs the ticket that changes its old uses outside the feature, or none with why`) }
      for (const t of p.tickets) {
        if (!t.id || !t.title || !t.what || !t.files?.length || !t.done?.length || !Array.isArray(t.after)) problems.push(`ticket ${t.id ?? '?'}: id, title, what, files, after and done are required`)
        for (const a of t.after ?? []) if (ids.indexOf(a) < 0 || ids.indexOf(a) >= ids.indexOf(t.id)) problems.push(`ticket ${t.id}: after "${a}" must name an earlier ticket`)
      }
    }
  }
  for (const [screen, at] of wanted) { const why = pageProblem(screen); if (why) problems.push(`${at}: ${why}`) }
  if (problems.length) throw fail(400, 'nothing was stored', { problems })
  return change((s) => {
    const put = <T>(old: T[], add: T[], key: (x: T) => string) => { for (const x of add) { const k = old.findIndex((o) => key(o) === key(x)); if (k < 0) old.push(x); else old[k] = x } return old.filter((x) => !(b.drop ?? []).includes(key(x))) }
    for (const i of items) { const a = s.answers[i.id]; if (a && (!i.options.some((o) => o.id === a.option) || (i.step === 'design' && i.options.length !== s.board.items.find((x) => x.id === i.id)?.options.length))) delete s.answers[i.id] }
    for (const id of b.reopen ?? []) delete s.answers[id]
    s.undid = false
    s.board.items = put(s.board.items, items, (x) => x.id)
    s.board.screens = put(s.board.screens, screens, (x) => x.id)
    s.board.files = put(s.board.files, files, (x) => x.path)
    if (b.plan) s.board.plan = b.plan
    if (b.words) {
      // A note lets Claude change a line the operator wrote: the newer text wins.
      if (noted.some((n) => s.copyNotes?.some((x) => x.id === n.note))) {
        const old = new Map((s.board.words?.places ?? []).flatMap((p) => p.lines.map((l) => [l.id, l.text])))
        for (const l of b.words.places.flatMap((p) => p.lines)) if (old.get(l.id) !== l.text) delete s.words?.[l.id]
      }
      s.board.words = b.words
    }
    if (b.map) s.board.map = b.map
    for (const t of terms) {
      const old = s.board.terms?.find((x) => x.id === t.id)
      const taken = (t.replaces ?? []).flatMap((id) => { const x = s.board.terms?.find((y) => y.id === id); const was = s.settled?.[id]; return [...(x?.was ?? []), ...(was ? [...was.was, was.word] : [])] })
      const now = s.settled?.[t.id]
      if (now && now.word === t.word && now.means === t.means && !taken.length) { t.was = old?.was; continue }
      if (old) { unsettle(s, t.id, t.word, t.means); t.was = old.was }
      t.was = [...new Set([...(t.was ?? []), ...taken])].filter((w) => !sameWord(w, t.word))
    }
    for (const id of b.drop ?? []) { delete s.settled?.[id]; delete s.checks?.[id] }
    for (const n of noted) {
      const note = notesOf(s).find((x) => x.id === n.note)!
      note.says = n.says.trim().slice(0, 600)
      for (const a of n.answers ?? []) {
        const i = s.board.items.find((x) => x.id === a.item)!
        const label = i.options.find((o) => o.id === a.option)!.label
        s.answers[i.id] = { option: a.option, label, text: note.text, at: new Date().toISOString() }
        note.changed = [...(note.changed ?? []), `${i.title} ${label}`]
      }
    }
    s.board.terms = put(s.board.terms ?? [], terms, (x) => x.id)
    return { ok: true, open: s.board.items.filter((i) => !s.answers[i.id]).map((i) => i.id) }
  })
}

// ── What the page reads ─────────────────────────────────────────────────────
export async function workshopView(): Promise<WorkshopView> {
  const s = await load()
  if (s.messages.some((m) => m.toSend || m.state === 'applying')) void deliver()
  const [session, checks, list, files, up] = await Promise.all([sessionOf(s), checksOf(s), changes(s.base), touched(s.base), fetch(`${APP}/favicon.svg`, { method: 'HEAD', signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false)])
  return { item: s.item, repo: REPO, app: APP, appUp: up, step: s.step, done: s.done, board: s.board, answers: s.answers, held: heldOf(s), messages: s.messages.filter((m) => !m.dropped).map(({ sent: _, toSend: __, ...m }) => ({ ...m, state: stateOf({ ...m, toSend: __ }) })), session, changes: list, touched: files, problem: s.problem, words: wordsOf(s), yourWords: s.words ?? {}, trial: s.trial ?? s.base, started: s.started ?? !!Object.keys(s.answers).length, settled: s.settled ?? {}, checks, termNotes: (s.termNotes ?? []).map((n) => noteView(s, n)), copyNotes: (s.copyNotes ?? []).map((n) => noteView(s, n)) }
}

export function workshopBrief(s: WorkshopView): string {
  return readFileSync(join(suiteRoot(), 'apps/jticket/prototype/workshop-brief.md'), 'utf8').replaceAll('{API}', API).replaceAll('{REPO}', REPO).replaceAll('{APP}', APP).replaceAll('{KEY}', s.item.key).replaceAll('{TITLE}', s.item.title).replaceAll('{TEXT}', s.item.text)
}

export async function resetWorkshop() {
  const s = await load()
  const live = await sessionOf(s)
  if (live && live.status !== 'gone') throw fail(409, 'Claude is still connected. End its session first.')
  await git('branch', `trial/kept-${Date.now()}`)
  await git('reset', '--hard', s.base)
  save(await fresh())
}
