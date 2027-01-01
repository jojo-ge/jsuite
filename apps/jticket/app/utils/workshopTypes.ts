// PROTOTYPE — throwaway (branch prototype/contract-flow). What the connected workshop's page, server and Claude session share.
import type { SettledTerm, TermCheck, TermNote, WorkshopMap, WorkshopTerm } from './workshopTerms'
import type { WorkshopWords } from './workshopWords'

export const WORKSHOP_STEPS = [
  { id: 'grill', label: 'Grill', icon: 'i-lucide-messages-square' },
  { id: 'design', label: 'Design', icon: 'i-lucide-smartphone' },
  { id: 'contract', label: 'Contract', icon: 'i-lucide-file-check' },
  { id: 'join', label: 'Join', icon: 'i-lucide-plug' },
  { id: 'review', label: 'Architecture', icon: 'i-lucide-route' },
  { id: 'plan', label: 'Build plan', icon: 'i-lucide-list-checks' },
] as const
export type WorkshopStep = (typeof WORKSHOP_STEPS)[number]['id']

/** One thing to settle: a question with its answers, or one thing to approve (a single answer). */
export interface WorkshopItem {
  id: string
  step: WorkshopStep
  title: string
  story: string
  /** The page (`/jticket/<design>?v=…`) beside it, unless an answer names its own. */
  screen?: string
  /** A design's page, `/jticket/<design>`: its options are versions of it, each at `?v=<option id>`. */
  page?: string
  /** A design's states, at `&s=<id>`; the first is the normal one. */
  states?: Array<{ id: string; label: string }>
  file?: string
  /** Text on the line of `file` it is about. */
  find?: string
  options: Array<{ id: string; label: string; then: string; rec?: boolean; screen?: string; edit?: { file: string; find: string; replace: string } }>
}
export const MIN_VERSIONS = 3
/** The page that shows an item, with one of its options and states. */
export function screenOf(item: WorkshopItem | null | undefined, option?: string, state?: string): string {
  const o = item?.options.find((x) => x.id === option)
  if (item?.page) return `${item.page}?v=${(o ?? item.options.at(-1))!.id}${state ? `&s=${state}` : ''}`
  return o?.screen ?? item?.screen ?? ''
}
/** A note on one part of the running app; notes are sent together. */
export interface WorkshopNote { text: string; element: WorkshopElement; version?: string }
export interface WorkshopScreen { id: string; label: string; note?: string }
export interface WorkshopFile { path: string; layer: string; why: string }
export interface WorkshopPlan {
  summary: string
  contract: Array<{ rule: string; example: string; file: string }>
  tickets: Array<{ id: string; title: string; what: string; files: string[]; after: string[]; done: string[] }>
  /** Every settled word: the ticket that changes its old uses outside the feature, or why none is needed. */
  words?: Array<{ term: string; ticket?: string; none?: string }>
}
export interface WorkshopBoard { items: WorkshopItem[]; screens: WorkshopScreen[]; files: WorkshopFile[]; plan: WorkshopPlan | null; words?: WorkshopWords | null; terms?: WorkshopTerm[]; map?: WorkshopMap | null }

/** What was clicked in the running app. */
export interface WorkshopElement { tag: string; text: string; label: string; testid: string; files: string[]; path: string; box: { x: number; y: number; w: number; h: number }; screen: string }
/** One thing said in a message: where it was put, what it is about, and the words, which can be edited while the message waits.
 *  `toSend` names each by number ({{0}}, or {{0| before it: }} for one that may be empty). `sync` is what else holds the same words. */
export interface WorkshopPart { where: string; thing: string; text: string; optional?: boolean; /** Has the copy's name tokens: what it is about, or the words too. */ names?: 'thing' | 'both'; sync?: string; note?: number }
export interface WorkshopMessage {
  id: string
  from: 'you' | 'claude'
  text: string
  at: string
  step: WorkshopStep
  /** What it is about, as the page shows it. */
  about?: string
  notes?: Array<{ on: string; text: string }>
  /** What is typed to the session; '' once it has it. */
  toSend?: string
  /** What you sent waits until Claude is quiet, goes over together with what else waits (`batch`), and is done once it is quiet again. */
  state?: 'queued' | 'applying' | 'done'
  batch?: string
  /** What was chosen, before any words: an answer, an approval. */
  lead?: string
  parts?: WorkshopPart[]
  /** Can be taken out of the queue; `undo` is the answer it replaced. */
  loose?: boolean
  undo?: { item: string; was: WorkshopView['answers'][string] | null }
  dropped?: boolean
}
export interface WorkshopChange { commit: string; title: string; at: string; files: Array<{ path: string; plus: number; minus: number }>; undone: boolean }
export interface WorkshopView {
  item: { key: string; title: string; text: string }
  repo: string
  app: string
  appUp: boolean
  step: WorkshopStep
  done: WorkshopStep[]
  board: WorkshopBoard
  answers: Record<string, { option: string; label: string; text: string; at: string }>
  messages: WorkshopMessage[]
  session: { agent: string; status: 'starting' | 'working' | 'idle' | 'asking' | 'gone'; doing: string; waiting: number } | null
  changes: WorkshopChange[]
  /** Files changed since the trial began, saved or not. */
  touched: Array<{ path: string; plus: number; minus: number; unsaved: boolean }>
  problem: string
  /** The feature's words as Claude drafted them, and the ones you wrote over them, by line. */
  words: WorkshopWords | null
  yourWords: Record<string, string>
  /** This run of the trial, so what the browser keeps belongs to it. */
  trial: string
  /** You pressed Start. */
  started: boolean
  settled: Record<string, SettledTerm>
  checks: Record<string, TermCheck>
  termNotes: TermNote[]
  copyNotes: TermNote[]
  /** The message being edited: the queue stands still. */
  held: string
}
