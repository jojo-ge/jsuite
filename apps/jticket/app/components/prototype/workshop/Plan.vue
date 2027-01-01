<script setup lang="ts">
// PROTOTYPE. What the workshop ends in: the contract, and what agents still have to do. Nothing here is filed anywhere.
const { view, openFile } = useWorkshop()
const plan = computed(() => view.value?.board.plan)
const title = (id: string) => plan.value?.tickets.find((t) => t.id === id)?.title ?? id
</script>

<template>
  <section v-if="plan" class="min-h-0 min-w-0 overflow-y-auto border-l border-default p-6 2xl:p-10">
    <p class="max-w-prose text-lg text-highlighted">{{ plan.summary }}</p>
    <p class="mt-2 text-sm text-muted">This plan stays on this page. No project or ticket was made in jTicket.</p>
    <h3 class="mt-8 text-lg font-semibold">What is fixed</h3>
    <ul class="mt-3 grid gap-4 2xl:grid-cols-2"><li v-for="c in plan.contract" :key="c.rule"><p class="font-medium">{{ c.rule }}</p><p class="text-muted">{{ c.example }}</p><button class="font-mono text-xs text-primary hover:underline" @click="openFile(c.file)">{{ c.file.split('/').pop() }}</button></li></ul>
    <h3 class="mt-10 text-lg font-semibold">What agents build, in this order</h3>
    <ol class="mt-3 divide-y divide-default">
      <li v-for="t in plan.tickets" :key="t.id" class="py-4">
        <p class="text-base font-medium">{{ t.title }}</p>
        <p class="mt-1 max-w-prose text-muted">{{ t.what }}</p>
        <ul class="mt-2 space-y-1"><li v-for="d in t.done" :key="d" class="flex gap-2"><UIcon name="i-lucide-square-check" class="mt-0.5 size-4 shrink-0 text-muted" />{{ d }}</li></ul>
        <p v-if="t.after.length" class="mt-2 text-sm text-muted">After: {{ t.after.map(title).join(', ') }}</p>
        <div class="mt-2 flex flex-wrap gap-x-3"><button v-for="f in t.files" :key="f" class="font-mono text-xs text-primary hover:underline" :title="f" @click="openFile(f)">{{ f.split('/').pop() }}</button></div>
      </li>
    </ol>
    <template v-if="plan.words?.length">
      <h3 class="mt-10 text-lg font-semibold">The glossary in the rest of the app</h3>
      <ul class="mt-3 space-y-2"><li v-for="w in plan.words" :key="w.term"><b class="font-medium">{{ view!.settled[w.term]?.word ?? w.term }}</b><span class="block text-muted">{{ w.ticket ? `Old uses change in: ${title(w.ticket)}` : w.none }}</span></li></ul>
    </template>
  </section>
</template>
