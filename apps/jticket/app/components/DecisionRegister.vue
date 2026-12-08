<script setup lang="ts">
// Codebase settings → Decision register: what this codebase's operator has
// decided about how work is cut into builds and what counts as risky here
// (~/utils/register.ts). The sessions that plan read it before they ask, and
// record what the operator newly decides; here the operator reads it, adds a
// decision by hand, rewords one, or takes one out that no longer holds.
// It informs a session, it never decides for one: risk is always asked.
import { groupRegister, REGISTER_KINDS, REGISTER_KIND_HINT, REGISTER_KIND_LABEL, type RegisterEntry, type RegisterKind } from '~/utils/register'

const props = defineProps<{ repo: string }>()
const emit = defineEmits<{ count: [n: number] }>()
const toast = useToast()
const { revision } = useLiveStatus()

const query = computed(() => ({ repo: props.repo }))
const { data, refresh } = useFetch<{ repo: string; entries: RegisterEntry[] }>('/api/repos/register', { query, server: false, lazy: true })
// A planning session records decisions while this page is open: redraw on any store change.
watch(revision, () => refresh())
const entries = computed(() => data.value?.entries ?? [])
watch(entries, (e) => emit('count', e.length), { immediate: true })
const groups = computed(() => groupRegister(entries.value))

const KIND_ITEMS = REGISTER_KINDS.map((value) => ({ label: REGISTER_KIND_LABEL[value], value }))
const blank = () => ({ open: false, key: '', kind: 'risk' as RegisterKind, statement: '', why: '', source: '' })
const modal = ref(blank())
const saving = ref(false)

function openAdd() {
  modal.value = { ...blank(), open: true }
}
function openEdit(e: RegisterEntry) {
  modal.value = { open: true, key: e.key, kind: e.kind, statement: e.statement, why: e.why, source: e.source }
}
const fail = (title: string, err: any) => toast.add({ title, description: String(err?.data?.statusMessage ?? err?.message ?? err), color: 'error' })

async function save() {
  const m = modal.value
  saving.value = true
  try {
    const body = { kind: m.kind, statement: m.statement, why: m.why, source: m.source }
    if (m.key) await $fetch('/api/repos/register', { method: 'PATCH', query: { repo: props.repo, key: m.key }, body })
    else await $fetch('/api/repos/register', { method: 'POST', query: query.value, body })
    modal.value.open = false
    await refresh()
  } catch (err) {
    fail("Couldn't save the decision", err)
  } finally {
    saving.value = false
  }
}
async function remove(e: RegisterEntry) {
  if (!confirm(`Take ${e.key} out of the register?\n\n“${e.statement}”\n\nPlanning sessions will stop reading it.`)) return
  try {
    await $fetch('/api/repos/register', { method: 'DELETE', query: { repo: props.repo, key: e.key } })
    await refresh()
  } catch (err) {
    fail("Couldn't remove the decision", err)
  }
}
</script>

<template>
  <div class="space-y-4" data-testid="decision-register">
    <p v-if="!entries.length" class="text-sm text-muted">
      Nothing recorded yet. The first ticket plan drafted here asks which of its changes you class as high risk, and writes your answer down — or add a decision yourself.
    </p>
    <section v-for="g in groups" :key="g.kind">
      <h3 class="mb-1 text-xs font-semibold uppercase tracking-wide text-muted" :title="REGISTER_KIND_HINT[g.kind]">{{ g.label }}</h3>
      <ul class="divide-y divide-default rounded-md border border-default">
        <li v-for="e in g.entries" :key="e.id" class="flex items-start gap-3 px-3 py-2">
          <span class="mt-0.5 shrink-0 font-mono text-xs text-dimmed">{{ e.key }}</span>
          <div class="min-w-0 flex-1">
            <p class="text-sm">{{ e.statement }}</p>
            <p v-if="e.why || e.source" class="text-xs text-muted">
              <template v-if="e.why">{{ e.why }}</template>
              <span v-if="e.source" class="font-mono text-dimmed">{{ e.why ? ' · ' : '' }}{{ e.source }}</span>
            </p>
          </div>
          <UButton icon="i-lucide-pencil" size="xs" color="neutral" variant="ghost" :aria-label="`Edit ${e.key}`" @click="openEdit(e)" />
          <UButton icon="i-lucide-trash-2" size="xs" color="error" variant="ghost" :aria-label="`Remove ${e.key}`" @click="remove(e)" />
        </li>
      </ul>
    </section>
    <UButton size="sm" variant="soft" icon="i-lucide-plus" @click="openAdd">Add a decision</UButton>

    <UModal v-model:open="modal.open" :title="modal.key ? `Edit ${modal.key}` : 'Add a decision'" :ui="{ content: 'sm:max-w-lg' }">
      <template #body>
        <div class="space-y-3">
          <UFormField label="About" :hint="REGISTER_KIND_HINT[modal.kind]">
            <USelect v-model="modal.kind" :items="KIND_ITEMS" value-key="value" class="w-full" />
          </UFormField>
          <UFormField label="The decision" required hint="in your words — one decision per entry">
            <UTextarea v-model="modal.statement" :rows="2" autoresize class="w-full" placeholder="Any architectural change to groups or seasons is high risk." />
          </UFormField>
          <UFormField label="Why" hint="optional">
            <UTextarea v-model="modal.why" :rows="2" autoresize class="w-full" />
          </UFormField>
          <UFormField label="Where it was decided" hint="optional — a project, graph or doc key">
            <UInput v-model="modal.source" class="w-full" placeholder="G-2" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton color="neutral" variant="ghost" @click="modal.open = false">Cancel</UButton>
          <UButton :disabled="!modal.statement.trim()" :loading="saving" @click="save">Save</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
