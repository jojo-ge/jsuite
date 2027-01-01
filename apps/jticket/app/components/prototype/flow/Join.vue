<script setup lang="ts">
// PROTOTYPE. Fake to real, one connection at a time, then the walkthrough.
import { LINKS, WALKS } from '~/composables/useFlowProto'
defineProps<{ part?: 'links' | 'walks' }>()
const { s, connect, open } = useFlowProto()
const all = computed(() => LINKS.every((l) => s.links[l.id] === 'real'))
const connectAll = () => LINKS.forEach((l, i) => setTimeout(() => connect(l.id), i * 350))
</script>

<template>
  <div class="space-y-5 text-sm">
    <div v-if="part !== 'walks'">
      <div class="mb-1 flex items-center justify-between"><h3 class="font-semibold">Fake to real</h3><UButton v-if="!all" size="xs" label="Connect all" @click="connectAll" /></div>
      <ul class="divide-y divide-default">
        <li v-for="l in LINKS" :key="l.id" class="flex items-center gap-3 py-2.5">
          <UIcon :name="s.links[l.id] === 'real' ? 'i-lucide-database' : s.links[l.id] === 'busy' ? 'i-lucide-loader-circle' : 'i-lucide-flask-conical'" class="size-4 shrink-0" :class="s.links[l.id] === 'busy' && 'animate-spin'" />
          <button class="min-w-0 flex-1 text-left" @click="open(l.file)">
            <span class="block font-medium">{{ l.label }}</span>
            <span class="block text-muted">{{ s.links[l.id] === 'real' ? l.to : `Now: ${l.from}` }}</span>
          </button>
          <UButton v-if="!s.links[l.id]" size="xs" color="neutral" variant="outline" label="Connect" @click="connect(l.id)" />
        </li>
      </ul>
    </div>
    <div v-if="part !== 'links'">
      <h3 class="mb-2 font-semibold">Walk through it</h3>
      <label v-for="w in WALKS" :key="w.id" class="flex items-center gap-3 py-1.5" :class="!all && 'text-dimmed'">
        <UCheckbox v-model="s.walks[w.id]" :disabled="!all" />{{ w.label }}
      </label>
    </div>
  </div>
</template>

