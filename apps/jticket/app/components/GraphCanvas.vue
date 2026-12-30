<script setup lang="ts">
// One stored graph, drawn left → right: a column per layer, a card per node,
// an arrow per edge. A long graph grows sideways and the canvas scrolls inside
// its own box, so the page keeps its height and the briefing under it stays
// in reach. Each card says what the node is (type, project or proposed), how
// far its project is, whether the human moved on into it, its outcome report
// and — for a build — its open HITL tickets and the size of its slice (a fact,
// never a flag). An arrow
// into a build says why it is a build of its own when the plan said so, and
// marks the cuts that hold a release until you have checked. A build that is a
// contract, a lane or a convergence says so. Clicking a card selects it (the
// page opens its briefing); in connect mode two clicks draw an edge, and an
// edge's × removes it. Nothing here starts anything.
import { hitlOpenLabel } from '~/utils/stillToWalk'
import { ROLE_HINT, ROLE_LABEL } from '~/utils/contractMarks'
import { CUT_REASON_LABEL, holdsRelease, NODE_STATE_LABEL, sliceDisplay, type CutReason, type GraphNodeState, type GraphNodeView, type GraphView } from '~/utils/graphs'

const props = defineProps<{
  graph: GraphView
  selected?: string | null
  /** Connect mode: the first click picks the edge's start, the second its end. */
  connecting?: boolean
}>()
const emit = defineEmits<{ select: [nodeId: string]; connect: [from: string, to: string]; removeEdge: [from: string, to: string] }>()

const NODE_W = 248
/** Taller when a build has HITL tickets open: their line takes up to two rows. */
const nodeH = computed(() => (props.graph.nodes.some((n) => n.hitlOpen?.length) ? 184 : 148))
/** Between two columns: room for the arrow and its "stacks on" chip. */
const LAYER_GAP = 88
/** Between the cards of one column. */
const NODE_GAP = 20
const PAD = 16

const layout = computed(() => {
  const cols: GraphNodeView[][] = []
  for (const n of props.graph.nodes) (cols[n.layer] ??= []).push(n)
  const full = cols.filter(Boolean)
  const tallest = Math.max(1, ...full.map((c) => c.length))
  const height = PAD * 2 + tallest * nodeH.value + (tallest - 1) * NODE_GAP
  const width = Math.max(NODE_W + PAD * 2, PAD * 2 + full.length * NODE_W + (full.length - 1) * LAYER_GAP)
  const pos = new Map<string, { x: number; y: number }>()
  full.forEach((col, c) => {
    const colH = col.length * nodeH.value + (col.length - 1) * NODE_GAP
    col.forEach((n, i) => pos.set(n.id, { x: PAD + c * (NODE_W + LAYER_GAP), y: (height - colH) / 2 + i * (nodeH.value + NODE_GAP) }))
  })
  const edges = props.graph.edges
    .filter((e) => pos.has(e.from) && pos.has(e.to))
    .map((e) => {
      const a = pos.get(e.from)!
      const b = pos.get(e.to)!
      const x1 = a.x + NODE_W
      const y1 = a.y + nodeH.value / 2
      const x2 = b.x
      const y2 = b.y + nodeH.value / 2
      const dx = Math.max(40, Math.abs(x2 - x1) / 2)
      const stacked = props.graph.nodes.find((n) => n.id === e.to)?.stackOn === e.from
      return { ...e, holds: holdsRelease(e), key: `${e.from}>${e.to}`, d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2 - 6} ${y2}`, lx: (x1 + x2) / 2, ly: (y1 + y2) / 2, stacked }
    })
  return { width, height, pos, edges }
})

// Sideways scrolling happens inside this box, never on the page. The canvas is
// centred only while it fits, so once it scrolls a card's x is its scroll offset.
const scroller = ref<HTMLElement>()
/** Bring a card into the box when it isn't whole in it: centred (on arrival), or by the shortest scroll. */
function reveal(id: string | null | undefined, how: 'centre' | 'nearest') {
  const el = scroller.value
  const p = id ? layout.value.pos.get(id) : undefined
  if (!el || !p || el.scrollWidth <= el.clientWidth) return
  const left = p.x - PAD
  const right = p.x + NODE_W + PAD
  if (left >= el.scrollLeft && right <= el.scrollLeft + el.clientWidth) return
  if (how === 'centre') el.scrollLeft = p.x + NODE_W / 2 - el.clientWidth / 2
  else if (left < el.scrollLeft) el.scrollTo({ left, behavior: 'smooth' })
  else if (right > el.scrollLeft + el.clientWidth) el.scrollTo({ left: right - el.clientWidth, behavior: 'smooth' })
}
// A long graph opens where the work is: on the selected card, else on the
// first one that isn't finished — not on a run of finished projects.
onMounted(() => {
  const current = [...props.graph.nodes].sort((a, b) => a.layer - b.layer).find((n) => n.state !== 'finished')
  reveal(props.selected ?? current?.id, 'centre')
})
watch(() => props.selected, (id) => nextTick(() => reveal(id, 'nearest')))

const STATE_COLOR: Record<GraphNodeState, 'neutral' | 'info' | 'success' | 'warning' | 'primary'> = {
  proposed: 'neutral',
  waiting: 'warning',
  ready: 'primary',
  entered: 'info',
  finished: 'success',
}
const STATE_ICON: Record<GraphNodeState, string> = {
  proposed: 'i-lucide-circle-dashed',
  waiting: 'i-lucide-hourglass',
  ready: 'i-lucide-circle-arrow-right',
  entered: 'i-lucide-circle-play',
  finished: 'i-lucide-circle-check',
}
const TYPE_ICON: Record<string, string> = {
  standard: 'i-lucide-hammer',
  plan: 'i-lucide-compass',
  prreview: 'i-lucide-git-pull-request',
  planreview: 'i-lucide-scan-search',
  predeploy: 'i-lucide-bug',
  research: 'i-lucide-telescope',
}

const from = ref<string | null>(null)
watch(() => props.connecting, () => (from.value = null))
function click(id: string) {
  if (!props.connecting) return emit('select', id)
  if (!from.value) from.value = id
  else if (from.value === id) from.value = null
  else {
    emit('connect', from.value, id)
    from.value = null
  }
}
</script>

<template>
  <div ref="scroller" class="overflow-x-auto overscroll-x-contain rounded-lg border border-default bg-elevated/30">
    <div class="relative mx-auto" :style="{ width: `${layout.width}px`, height: `${layout.height}px` }">
      <svg class="pointer-events-none absolute inset-0 overflow-visible text-muted/60" :width="layout.width" :height="layout.height">
        <defs>
          <marker id="gc-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
          </marker>
        </defs>
        <path
          v-for="e in layout.edges"
          :key="e.key"
          :d="e.d"
          fill="none"
          stroke="currentColor"
          :stroke-width="e.stacked ? 2.5 : 1.5"
          marker-end="url(#gc-arrow)"
        />
      </svg>
      <!-- Edge chips: "stacks" on a build stacked on its upstream; × in connect mode removes the edge. -->
      <template v-for="e in layout.edges" :key="`l-${e.key}`">
        <button
          v-if="connecting"
          type="button"
          class="absolute flex -translate-x-1/2 -translate-y-1/2 items-center rounded-full border border-default bg-default p-0.5 text-muted hover:border-error hover:text-error"
          :style="{ left: `${e.lx}px`, top: `${e.ly}px` }"
          aria-label="Remove this edge"
          @click="emit('removeEdge', e.from, e.to)"
        >
          <UIcon name="i-lucide-x" class="size-3.5" />
        </button>
        <span
          v-else-if="e.holds"
          class="absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-full border border-warning/60 bg-default px-2 py-0.5 text-[11px] text-warning"
          :style="{ left: `${e.lx}px`, top: `${e.ly}px` }"
          :title="`${CUT_REASON_LABEL[e.reason as CutReason]}${e.why ? ` — ${e.why}` : ''}. It is built right away; its pull request waits until you have checked.`"
        >
          <UIcon name="i-lucide-hand" class="size-3" /> {{ e.reason === 'verify' ? 'verify first' : 'check first' }}
        </span>
        <span
          v-else-if="e.stacked || e.reason"
          class="absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-default bg-default px-2 py-0.5 text-[11px] text-muted"
          :style="{ left: `${e.lx}px`, top: `${e.ly}px` }"
          :title="e.reason ? `${CUT_REASON_LABEL[e.reason as CutReason]}${e.why ? ` — ${e.why}` : ''}` : 'Its integration branch is cut from the build before it'"
        >
          {{ e.reason === 'improvement' ? 'improves' : e.reason === 'depends' ? 'depends on' : 'stacks on' }}
        </span>
      </template>

      <button
        v-for="n in graph.nodes"
        :key="n.id"
        type="button"
        class="absolute flex flex-col gap-1.5 overflow-hidden rounded-lg border bg-default p-3 text-left shadow-sm transition"
        :class="[
          n.state === 'proposed' ? 'border-dashed border-default' : 'border-default',
          selected === n.id || from === n.id ? 'ring-2 ring-primary' : 'hover:border-primary',
        ]"
        :style="{ left: `${layout.pos.get(n.id)?.x}px`, top: `${layout.pos.get(n.id)?.y}px`, width: `${NODE_W}px`, height: `${nodeH}px` }"
        @click="click(n.id)"
      >
        <div class="flex items-center gap-1.5">
          <UIcon :name="TYPE_ICON[n.mode] ?? 'i-lucide-folder'" class="size-3.5 shrink-0 text-muted" />
          <span v-if="n.role && n.role !== 'build'" class="text-[11px] font-semibold text-primary" :title="ROLE_HINT[n.role]">{{ ROLE_LABEL[n.role] }}</span>
          <span v-else class="text-[11px] font-medium text-muted">{{ n.type }}</span>
          <span v-if="n.project" class="whitespace-nowrap font-mono text-[11px] text-dimmed">{{ n.project.key }}</span>
          <UBadge :color="STATE_COLOR[n.state]" :icon="STATE_ICON[n.state]" variant="subtle" size="sm" class="ml-auto max-w-36 truncate">
            {{ NODE_STATE_LABEL[n.state] }}
          </UBadge>
        </div>
        <p class="line-clamp-2 w-full text-sm font-semibold leading-snug" :class="n.state === 'proposed' ? 'text-muted' : ''" :title="n.title">
          {{ n.title }}
        </p>
        <div class="mt-auto flex flex-col gap-0.5 text-xs">
          <div v-if="n.project" class="flex items-center gap-2">
            <span class="text-muted">{{ n.tickets.done }}/{{ n.tickets.total }} tickets</span>
            <span v-if="n.running" class="flex items-center gap-1 text-info"><UIcon name="i-lucide-loader" class="size-3.5" /> running</span>
            <span v-if="n.outcomeDoc" class="ml-auto flex items-center gap-1 text-success"><UIcon name="i-lucide-file-check-2" class="size-3.5" /> Outcome report</span>
          </div>
          <span v-else class="text-dimmed">No project yet — moving on creates it</span>
          <span v-if="n.hitlOpen?.length" class="flex min-w-0 items-start gap-1 text-warning" :title="hitlOpenLabel(n.hitlOpen)">
            <UIcon name="i-lucide-hand" class="mt-px size-3.5 shrink-0" />
            <span class="line-clamp-2">{{ hitlOpenLabel(n.hitlOpen) }}</span>
          </span>
          <span
            v-if="n.mode === 'standard' && n.slice && (n.slice.state !== 'unknown' || n.sharedWith?.length)"
            class="flex min-w-0 items-start gap-1"
            :class="sliceDisplay(n.slice, n.sharedWith).shared ? 'text-warning' : n.slice.state === 'ok' ? 'text-muted' : 'text-dimmed'"
            :title="sliceDisplay(n.slice, n.sharedWith).title"
          >
            <UIcon :name="sliceDisplay(n.slice, n.sharedWith).shared ? 'i-lucide-git-branch' : 'i-lucide-diff'" class="mt-px size-3.5 shrink-0" />
            <span class="line-clamp-2">{{ sliceDisplay(n.slice, n.sharedWith).text }}</span>
          </span>
        </div>
      </button>
    </div>
  </div>
</template>
