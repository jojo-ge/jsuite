<script setup lang="ts">
// Answer a deploy — it went out, or it didn't. Going out makes every ticket
// open in the Post-deploy project due for this deploy and starts its
// inspection and its release notes; the modal says so before the operator
// confirms, and warns when it goes out over open pre-deploy tickets. See
// ~/utils/deploys.ts.
import type { DeployView, StandingSummary } from '~/utils/deploys'

const props = defineProps<{
  deploy: DeployView | null
  deployed: boolean
  predeploy: StandingSummary | null
  postdeploy: StandingSummary | null
  busy?: boolean
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ mark: [body: { deployed: boolean; head?: string; note?: string; inspect?: boolean; notes?: boolean }] }>()

const head = ref('')
const note = ref('')
const inspect = ref(true)
const notes = ref(true)

watch(open, (isOpen) => {
  if (!isOpen) return
  head.value = props.deploy?.head ?? ''
  note.value = ''
  inspect.value = true
  notes.value = true
})

const headOk = computed(() => !!cleanSha(head.value))
// What becomes due: everything open in Post-deploy now that no earlier deploy already made due.
const becomesDue = computed(() => props.postdeploy?.waiting ?? 0)

function submit() {
  if (!props.deploy) return
  if (!props.deployed) return emit('mark', { deployed: false, note: note.value.trim() || undefined })
  if (!headOk.value) return
  emit('mark', {
    deployed: true,
    head: sameCommit(cleanSha(head.value), props.deploy.head) ? undefined : cleanSha(head.value),
    note: note.value.trim() || undefined,
    inspect: inspect.value,
    notes: notes.value,
  })
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="deploy ? (deployed ? `${deploy.key} went out` : `${deploy.key} did not ship`) : 'Answer the deploy'"
    :ui="{ content: 'max-w-xl' }"
  >
    <template #body>
      <div v-if="deploy" class="space-y-4">
        <template v-if="deployed">
          <UFormField label="The commit that went out" help="The audited commit, unless something else was released.">
            <UInput v-model="head" class="w-full font-mono" :color="headOk ? undefined : 'error'" aria-label="Commit that went out" />
          </UFormField>
          <div
            v-if="predeploy?.open"
            class="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm"
            role="status"
          >
            <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-warning" />
            <p>
              {{ predeploy.open }} pre-deploy ticket{{ predeploy.open === 1 ? ' is' : 's are' }} still open. Marking this records that it went out over
              {{ predeploy.open === 1 ? 'it' : 'them' }}; {{ predeploy.open === 1 ? 'it stays' : 'they stay' }} in Pre-deploy for the next one.
            </p>
          </div>
          <ul class="space-y-1 text-sm text-muted">
            <li class="flex items-start gap-2">
              <UIcon name="i-lucide-calendar-check" class="mt-0.5 size-4 shrink-0" />
              <span>
                <template v-if="becomesDue">{{ becomesDue }} post-deploy ticket{{ becomesDue === 1 ? ' becomes' : 's become' }} due. The next audit will not start until {{ becomesDue === 1 ? 'it is' : 'they are' }} closed.</template>
                <template v-else>No post-deploy ticket is waiting, so nothing becomes due.</template>
              </span>
            </li>
          </ul>
          <div class="space-y-2">
            <USwitch v-model="inspect" label="Inspect it — one session checks what production runs and works the due tickets, reading only" />
            <USwitch v-model="notes" label="Write release notes — one session writes up everything that went out" />
          </div>
        </template>
        <p v-else class="text-sm text-muted">
          Nothing becomes due and no session starts. The next audit starts from the same base, {{ deploy.base.slice(0, 7) }}.
        </p>
        <UFormField label="Note" help="Optional — anything worth remembering about this answer.">
          <UTextarea v-model="note" :rows="2" autoresize class="w-full" aria-label="Note" />
        </UFormField>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">Cancel</UButton>
        <UButton
          :icon="deployed ? 'i-lucide-rocket' : 'i-lucide-circle-slash'"
          :color="deployed ? 'primary' : 'neutral'"
          :loading="busy"
          :disabled="deployed && !headOk"
          @click="submit"
        >
          {{ deployed ? 'Mark as gone out' : 'Mark as not shipped' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
