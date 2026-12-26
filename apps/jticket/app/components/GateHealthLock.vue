<script setup lang="ts">
// Gate health's machine lock: who holds the codebase's verification locks
// now, on which step and for how long, who waits behind them — live, from
// the fleet's own stream — and what the lock history says about how long
// runs take, vary and wait. The one implementation is FleetLocks.vue (the
// Fleet page's lock line and its old `?locks=1` link both arrive here). With
// no `locks` command on the codebase's fleet record, a line says where to
// set one up. See ~/utils/fleetLocks.ts.
const { selectedPath } = useCodebase()
const { snapshot, live } = useFleet()

const locks = computed(() => snapshot.value?.locks ?? [])
const error = computed(() => snapshot.value?.locksError ?? '')
const hasLocks = computed(() => !!(locks.value.length || error.value))
</script>

<template>
  <section id="locks" class="scroll-mt-6 space-y-3">
    <div class="flex items-center gap-2">
      <h2 class="text-lg font-semibold">Machine lock</h2>
      <span v-if="hasLocks" class="flex items-center gap-1 text-xs text-muted">
        <span class="size-1.5 rounded-full" :class="live === 'live' ? 'bg-success' : 'bg-warning'" />{{ live === 'live' ? 'live' : live }}
      </span>
    </div>
    <div v-if="!snapshot" class="text-sm text-muted">Reading the fleet…</div>
    <FleetLocks v-else-if="hasLocks && selectedPath" :repo="selectedPath" :locks="locks" :error="error" />
    <div v-else class="rounded-lg border border-dashed border-default px-4 py-6 text-sm text-muted">
      This codebase's fleet record has no <code class="font-mono">locks</code> command, so the machine's verification lock can't be read here.
      Set up the fleet — <NuxtLink to="/fleet" class="text-primary hover:underline">Fleet</NuxtLink> or Codebase settings → Fleet — and its record can name one.
    </div>
  </section>
</template>
