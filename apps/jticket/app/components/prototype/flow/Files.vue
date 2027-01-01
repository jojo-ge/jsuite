<script setup lang="ts">
// PROTOTYPE. The code this feature touches, by layer. A file shows what waits in it, and what the last answer changed in it.
// `nested` lists the step's things to settle under the file they live in.
import { P, diffLines, itemDone, type StepId } from '~/composables/useFlowProto'
const props = defineProps<{ step: StepId; nested?: boolean; row?: boolean }>()
const { s, open, locked } = useFlowProto()
const { items, item, goTo } = useFlowDesk(() => props.step)
const groups = [{ name: 'Contract', files: [P.page, P.rules, P.tests] }, { name: 'Screens', files: [P.sheet, P.card, P.member] }, { name: 'App', files: [P.use] }, { name: 'Server', files: [P.route, P.service, P.schema] }]
const base = (f: string) => f.split('/').pop()!
const here = (f: string) => items.value.map((x, k) => ({ x, k })).filter(({ x }) => x.file === f && x.kind !== 'path')
const waiting = (f: string) => here(f).filter(({ x }) => !itemDone(x)).length
const delta = (f: string) => {
  const was = s.was?.[f]
  if (was === undefined || was === s.files[f]) return null
  const d = diffLines(was, s.files[f])
  return { plus: d.plus.length, minus: d.minus.length }
}
</script>

<template>
  <div :class="row ? 'flex flex-wrap gap-x-1 px-1 py-1' : 'py-2'">
    <div v-for="g in groups" :key="g.name" :class="row ? 'contents' : 'mb-4'">
      <p v-if="!row" class="px-3 py-1 text-xs text-muted">{{ g.name }}</p>
      <template v-for="f in g.files" :key="f">
        <button class="flex items-center gap-2 text-left font-mono text-[13px]" :class="[row ? 'rounded px-2 py-0.5' : 'w-full px-3 py-1', s.open === f ? 'bg-elevated text-highlighted' : 'text-muted hover:bg-elevated/50']" :title="f" @click="open(f)">
          <UIcon v-if="!row" :name="locked(f) ? 'i-lucide-lock' : 'i-lucide-file-code'" class="size-3.5 shrink-0" />
          <span class="truncate">{{ base(f) }}</span>
          <span v-if="delta(f)" class="ml-auto shrink-0 text-xs"><span class="text-success">+{{ delta(f)!.plus }}</span> <span class="text-error">−{{ delta(f)!.minus }}</span></span>
          <span v-else-if="!nested && waiting(f) && step !== 'build'" class="ml-auto grid size-4 shrink-0 place-items-center rounded-full bg-warning/20 font-sans text-[11px] text-warning" :title="`${waiting(f)} to settle here`">{{ waiting(f) }}</span>
        </button>
        <template v-if="nested && step !== 'build'">
          <button v-for="{ x, k } in here(f)" :key="x.id" class="flex w-full items-start gap-2 py-1 pl-8 pr-3 text-left text-[13px]" :class="item.id === x.id ? 'font-medium text-highlighted' : 'text-muted hover:text-highlighted'" @click="goTo(k)">
            <UIcon :name="itemDone(x) ? 'i-lucide-check' : item.id === x.id ? 'i-lucide-arrow-right' : 'i-lucide-circle-dashed'" class="mt-0.5 size-3.5 shrink-0" :class="!itemDone(x) && 'text-warning'" />{{ x.kind === 'word' ? 'Planning comment' : x.label }}
          </button>
        </template>
      </template>
    </div>
  </div>
</template>
