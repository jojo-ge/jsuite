<script setup lang="ts">
// Deploys: where a codebase's product cycle closes. Its two standing projects
// — Pre-deploy (what must be settled before the next deploy) and Post-deploy
// (what waits until after it) — and the record of every deploy: the window
// its audit swept, the verdict, whether it went out, the post-deploy tickets
// that became due, its inspection and its release notes. The codebase's own
// audit opens a record; the operator answers it here. ~/utils/deploys.ts.
import { STANDING, STANDING_META, type DeployView } from '~/utils/deploys'

useHead({ title: 'Deploys' })

const { selectedPath, current, label, scopedProjects } = useCodebase()
const codebaseName = computed(() => (current.value ? label(current.value) : 'this codebase'))
const { revision } = useLiveStatus()
const { snapshot, error, busy, refresh, makeProjects, mark, startInspection, cancelInspection, startNotes, cancelNotes, remove, foldIn } = useDeploys(selectedPath)

onMounted(refresh)
// An audit opening a record, a ticket closing, a session reporting — all land in the store.
watch([revision, selectedPath], refresh)

const ready = computed(() => !!snapshot.value && snapshot.value.repo === selectedPath.value)
const deploys = computed(() => (ready.value ? snapshot.value!.deploys : []))
const pending = computed(() => deploys.value.find((d) => d.status === 'pending') ?? null)
const history = computed(() => deploys.value.filter((d) => d.status !== 'pending'))
const live = computed(() => deploys.value.find((d) => d.key === snapshot.value?.live) ?? null)
const newestKey = computed(() => deploys.value[0]?.key ?? '')
const standing = computed(() => snapshot.value?.projects ?? { predeploy: null, postdeploy: null })
const gate = computed(() => snapshot.value?.gate ?? { open: true, blocker: null })
// The first few due tickets by key; the deploy's own record below lists them all.
const gateKeys = computed(() => (gate.value.blocker?.tickets ?? []).slice(0, 8))

// The old projects still to fold in, and the ones that would be left alone.
const fold = computed(() => (ready.value ? snapshot.value!.fold : []))
const foldable = computed(() => fold.value.filter((f) => !f.blocked))
const foldBlocked = computed(() => fold.value.filter((f) => f.blocked))
const foldTickets = computed(() => foldable.value.reduce((n, f) => n + f.move.length, 0))
const showFold = ref(false)

// Audit boards from before the standing projects: each was one audit run's project.
const oldBoards = computed(() => scopedProjects.value.filter((p) => p.mode === 'predeploy').sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
const showOld = ref(false)

const answering = ref<DeployView | null>(null)
const answerDeployed = ref(true)
const answerOpen = ref(false)
function openAnswer(deploy: DeployView, deployed: boolean) {
  answering.value = deploy
  answerDeployed.value = deployed
  answerOpen.value = true
}
async function submitAnswer(body: { deployed: boolean; head?: string; note?: string; inspect?: boolean; notes?: boolean }) {
  if (!answering.value) return
  if (await mark(answering.value, body)) answerOpen.value = false
}
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="py-8">
      <div class="space-y-6">
        <div>
          <h1 class="text-2xl font-bold">Deploys</h1>
          <p class="max-w-3xl text-sm text-muted">
            Where {{ codebaseName }}'s cycle closes. Its pre-deploy audit files into two standing projects, and so does every follow-up a run leaves behind.
            Each audited deploy is answered here: it went out, or it didn't. One that went out is inspected and gets release notes, and what it leaves open holds the next audit.
          </p>
        </div>

        <div v-if="!selectedPath" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">Pick a codebase first.</div>
        <p v-else-if="error" class="text-sm text-error">{{ error }}</p>
        <div v-else-if="!ready" class="text-sm text-muted">Loading…</div>

        <template v-else>
          <!-- Can an audit start? -->
          <div
            class="flex items-start gap-3 rounded-lg border px-4 py-3 text-sm"
            :class="gate.open ? 'border-success/40 bg-success/5' : 'border-warning/50 bg-warning/10'"
            role="status"
          >
            <UIcon :name="gate.open ? 'i-lucide-circle-check' : 'i-lucide-octagon-pause'" class="mt-0.5 size-5 shrink-0" :class="gate.open ? 'text-success' : 'text-warning'" />
            <div class="min-w-0">
              <p class="font-medium">{{ gate.open ? 'A pre-deploy audit can start' : "A pre-deploy audit can't start yet" }}</p>
              <p v-if="gate.blocker?.failed === 'unanswered'" class="text-muted">
                {{ gate.blocker.deploy }} was audited and nobody has said whether it went out. Answer it below.
              </p>
              <p v-else-if="gate.blocker?.failed === 'due'" class="text-muted">
                {{ gate.blocker.tickets.length }} post-deploy ticket{{ gate.blocker.tickets.length === 1 ? ' is' : 's are' }} still open from {{ gate.blocker.deploy }}:
                <template v-for="(key, i) in gateKeys" :key="key">
                  <NuxtLink :to="`/tickets/${key}`" class="font-mono text-primary hover:underline">{{ key }}</NuxtLink><template v-if="i < gateKeys.length - 1">, </template>
                </template><template v-if="gate.blocker.tickets.length > gateKeys.length"> and {{ gate.blocker.tickets.length - gateKeys.length }} more</template>.
                Close {{ gate.blocker.tickets.length === 1 ? 'it' : 'them' }} out, or move what is really a build of its own out of Post-deploy.
              </p>
              <p v-else class="text-muted">
                <template v-if="live">The last deploy on record is {{ live.key }}, at <span class="font-mono">{{ live.head.slice(0, 7) }}</span>: the next audit starts its window there.</template>
                <template v-else>No deploy is on record yet, so the first audit names the commit that is live now.</template>
                The audit is the codebase's own skill; it opens its record here before it sweeps.
              </p>
            </div>
          </div>

          <!-- The deploy waiting for its answer -->
          <section v-if="pending" aria-label="Deploy waiting for your answer">
            <h2 class="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Waiting for your answer</h2>
            <DeployRecord
              :deploy="pending"
              :busy="busy"
              expanded
              newest
              @answer="(deployed) => openAnswer(pending!, deployed)"
              @remove="remove(pending!)"
            />
          </section>

          <!-- The two standing projects -->
          <section aria-label="Standing projects">
            <h2 class="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Standing projects</h2>
            <div class="grid gap-3 md:grid-cols-2">
              <template v-for="which in STANDING" :key="which">
                <NuxtLink
                  v-if="standing[which]"
                  :to="`/projects/${standing[which]!.key}`"
                  class="block rounded-lg border border-default bg-elevated/30 p-4 transition hover:border-primary/50 hover:bg-elevated/60"
                >
                  <div class="flex items-center gap-2">
                    <UIcon :name="STANDING_META[which].icon" class="size-5 text-primary" />
                    <span class="font-semibold">{{ STANDING_META[which].title }}</span>
                    <span class="font-mono text-xs text-dimmed">{{ standing[which]!.key }}</span>
                  </div>
                  <p class="mt-1 text-sm text-muted">{{ STANDING_META[which].blurb }}</p>
                  <div class="mt-3 flex flex-wrap gap-2 text-xs">
                    <UBadge :color="standing[which]!.open ? 'warning' : 'neutral'" variant="subtle">{{ standing[which]!.open }} open</UBadge>
                    <UBadge v-if="standing[which]!.reproduce" color="neutral" variant="outline" icon="i-lucide-bug">{{ standing[which]!.reproduce }} to reproduce</UBadge>
                    <UBadge v-if="standing[which]!.hitl" color="neutral" variant="outline" icon="i-lucide-hand">{{ standing[which]!.hitl }} need you</UBadge>
                    <template v-if="which === 'postdeploy'">
                      <UBadge v-if="standing[which]!.due" color="error" variant="subtle">{{ standing[which]!.due }} due</UBadge>
                      <UBadge v-if="standing[which]!.waiting" color="neutral" variant="outline">{{ standing[which]!.waiting }} waiting for the next deploy</UBadge>
                    </template>
                  </div>
                </NuxtLink>
                <div v-else class="rounded-lg border border-dashed border-default p-4">
                  <div class="flex items-center gap-2">
                    <UIcon :name="STANDING_META[which].icon" class="size-5 text-muted" />
                    <span class="font-semibold">{{ STANDING_META[which].title }}</span>
                  </div>
                  <p class="mt-1 text-sm text-muted">{{ STANDING_META[which].blurb }} Not made yet.</p>
                </div>
              </template>
            </div>
            <UButton
              v-if="!standing.predeploy || !standing.postdeploy"
              class="mt-3"
              size="sm"
              icon="i-lucide-plus"
              :loading="busy === 'projects'"
              @click="makeProjects"
            >
              Make the standing projects
            </UButton>
          </section>

          <!-- The old projects, still to fold in -->
          <section v-if="fold.length" class="rounded-lg border border-default bg-elevated/30 p-4" aria-label="Old projects to fold in">
            <div class="flex flex-wrap items-center gap-3">
              <UIcon name="i-lucide-combine" class="size-5 shrink-0 text-primary" />
              <div class="min-w-0 flex-1">
                <p class="font-medium">
                  {{ foldable.length }} old project{{ foldable.length === 1 ? '' : 's' }} can be folded in
                  <span class="font-normal text-muted">· {{ foldTickets }} open ticket{{ foldTickets === 1 ? '' : 's' }} would move</span>
                </p>
                <p class="text-sm text-muted">
                  Audit boards go to Pre-deploy, follow-ups projects to Post-deploy. Each emptied project is marked done and keeps its finished tickets and docs.
                </p>
              </div>
              <UButton size="sm" color="neutral" variant="ghost" :icon="showFold ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" :aria-expanded="showFold" @click="showFold = !showFold">
                {{ showFold ? 'Hide' : 'Show' }}
              </UButton>
              <UButton size="sm" icon="i-lucide-combine" :loading="busy === 'fold'" :disabled="!foldable.length" @click="foldIn">Fold in</UButton>
            </div>
            <ul v-if="showFold" class="mt-3 space-y-1 border-t border-default pt-3 text-sm">
              <li v-for="f in fold" :key="f.projectId" class="flex flex-wrap items-baseline gap-x-2">
                <NuxtLink :to="`/projects/${f.key}`" class="font-mono text-xs text-primary hover:underline">{{ f.key }}</NuxtLink>
                <span class="min-w-0 truncate">{{ f.title }}</span>
                <span v-if="f.blocked" class="text-warning">left alone: {{ f.blocked }}</span>
                <span v-else class="text-muted">{{ f.move.length }} to {{ STANDING_META[f.to].title }}<template v-if="f.stay"> · {{ f.stay }} finished stay</template></span>
              </li>
            </ul>
            <p v-if="foldBlocked.length && !showFold" class="mt-2 text-xs text-warning">
              {{ foldBlocked.length }} would be left alone: work is in flight there.
            </p>
          </section>

          <!-- Every deploy answered so far -->
          <section aria-label="Deploys">
            <h2 class="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">Deploys</h2>
            <div v-if="!history.length" class="rounded-lg border border-dashed border-default px-4 py-10 text-center text-sm text-muted">
              No deploy has been answered yet. A record appears when the codebase's pre-deploy audit opens one.
            </div>
            <div v-else class="space-y-3">
              <DeployRecord
                v-for="d in history"
                :key="d.id"
                :deploy="d"
                :busy="busy"
                :newest="d.key === newestKey"
                :expanded="d.key === snapshot?.live"
                @answer="(deployed) => openAnswer(d, deployed)"
                @inspect="startInspection(d)"
                @cancel-inspect="cancelInspection(d)"
                @notes="startNotes(d)"
                @cancel-notes="cancelNotes(d)"
                @remove="remove(d)"
              />
            </div>
          </section>

          <!-- Audit boards from before the standing projects -->
          <section v-if="oldBoards.length" aria-label="Past audit boards">
            <UButton
              :icon="showOld ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
              variant="ghost"
              color="neutral"
              size="sm"
              :aria-expanded="showOld"
              @click="showOld = !showOld"
            >
              Past audit boards · {{ oldBoards.length }}
            </UButton>
            <span class="ml-2 text-xs text-dimmed">one project per audit run, from before the standing projects</span>
            <ul v-if="showOld" class="mt-2 space-y-1 text-sm">
              <li v-for="p in oldBoards" :key="p.id" class="flex flex-wrap items-baseline gap-x-2">
                <NuxtLink :to="`/projects/${p.key}`" class="font-mono text-xs text-primary hover:underline">{{ p.key }}</NuxtLink>
                <span class="min-w-0 truncate">{{ p.title }}</span>
                <span class="text-xs text-dimmed">{{ p.doneAt ? 'done' : 'open' }}</span>
              </li>
            </ul>
          </section>
        </template>
      </div>
    </UContainer>

    <DeployMarkModal
      v-model:open="answerOpen"
      :deploy="answering"
      :deployed="answerDeployed"
      :predeploy="standing.predeploy"
      :postdeploy="standing.postdeploy"
      :busy="!!answering && busy === `mark:${answering.key}`"
      @mark="submitAnswer"
    />
  </div>
</template>
