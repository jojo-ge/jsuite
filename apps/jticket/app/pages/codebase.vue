<script setup lang="ts">
// Codebase settings — everything jTicket knows about how THIS codebase wants
// agents to work in it, as opposed to what any one project is doing:
//
//   Worktrees — the codebase's worktree guide (written by the kickoff agent,
//               read by every worktree consumer) and the branches connected
//               to worktrees made from it.
//   Fleet     — the codebase's fleet record: the two commands behind the
//               Fleet page (written by the fleet setup agent).
//   Prompts   — the codebase's hand-off overrides, the layer between a
//               project's own and the global defaults.
//   Verification — the most any check jTicket asks for here may run
//               (`verifyCeiling`): the whole gate, or light checks only.
//   Verification rules — extra command patterns the analytics classify as
//               verification runs here (see server/utils/verification.ts).
//   Monitors  — the codebase's repeatable checks of its services and its
//               code; set up here or on the Monitors page, run from there.
//
// Scoped to the selected codebase, like every other page.
import { VERIFY_CEILING_LABELS, type VerifyCeiling } from '~/utils/runPlan'

useHead({ title: 'Codebase settings' })

const { refresh } = useTracker()
const { current, refreshCodebases, label, scopedProjects, saveCodebaseVerifyCeiling } = useCodebase()
const toast = useToast()
// The most any check here may run. Saved on pick; a run reads it at every sweep, so a change applies from the next one.
const ceilingItems: Array<{ value: VerifyCeiling; label: string; hint: string }> = [
  { value: 'full', label: VERIFY_CEILING_LABELS.full, hint: "A merge step picks full or light; a review's last fix merge, or one gate sweep when there is none, runs the codebase's whole gate before the run ships." },
  { value: 'light', label: VERIFY_CEILING_LABELS.light, hint: 'Lint, typecheck and the tests of what changed, filtered down — never a whole suite, at any merge, gate sweep or hand-off.' },
]
const savingCeiling = ref(false)
async function pickCeiling(value: VerifyCeiling) {
  if (!current.value || current.value.verifyCeiling === value) return
  savingCeiling.value = true
  try {
    await saveCodebaseVerifyCeiling(current.value.path, value)
  } catch (err: any) {
    toast.add({ title: 'Could not save the verification level', description: String(err?.statusMessage ?? err?.message ?? err), color: 'error' })
  } finally {
    savingCeiling.value = false
  }
}
const { available: herdrUp } = useHerdr()
const { revision } = useLiveStatus()
const { render } = useMarkdown()
const { kickingOff, runKickoff, copyKickoff, clearGuide } = useWorktrees()
const { monitors, refresh: refreshMonitors, busy: monitorBusy, discover: discoverMonitors } = useMonitors()

onMounted(() => {
  refresh().catch(() => {})
  refreshCodebases().catch(() => {})
  refreshMonitors()
})
// The kickoff agent PUTs the guide, a connect agent POSTs a link — both land
// in the store, and the stream says so.
watch(revision, () => {
  refreshCodebases().catch(() => {})
  refreshMonitors()
})

const { settingUp: settingUpFleet, runSetup: runFleetSetup, copySetup: copyFleetSetup, clearRecord: clearFleetRecord } = useFleetSetup()
const fleet = computed(() => current.value?.fleet ?? null)
const fleetState = computed(() => current.value?.fleetStanding?.state ?? 'missing')
const guide = computed(() => current.value?.worktreeGuide ?? null)
const state = computed(() => current.value?.worktree.state ?? 'missing')
const showGuide = ref(false)

const STATE_BADGE = {
  missing: { color: 'neutral', label: 'Not set up' },
  ready: { color: 'success', label: 'Ready' },
  stale: { color: 'warning', label: 'Stale' },
} as const

// Which of this codebase's projects each link belongs to — links are keyed by
// branch, and a project names its integration branch.
function projectsOn(branch: string) {
  return scopedProjects.value.filter((p) => p.integrationBranch === branch)
}

function when(iso: string) {
  return iso ? new Date(iso).toLocaleString() : ''
}
// The decision register's badge: how many decisions the card below holds.
const registerCount = ref(0)
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="space-y-6 py-6">
      <div>
        <h1 class="text-xl font-semibold">Codebase settings</h1>
        <p v-if="current" class="mt-1 text-sm text-muted">
          <span class="font-medium text-default">{{ label(current) }}</span>
          <span class="ml-2 font-mono text-xs">{{ current.path }}</span>
        </p>
      </div>

      <div v-if="!current" class="flex items-center gap-2 py-10 text-sm text-muted">
        <UIcon name="i-lucide-loader-2" class="animate-spin" /> Loading the codebase…
      </div>

      <template v-else>
        <!-- ── Worktrees ── -->
        <UCard>
          <template #header>
            <div class="flex flex-wrap items-center gap-3">
              <UIcon name="i-lucide-git-fork" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Worktrees</h2>
                <p class="text-xs text-muted">
                  How this codebase creates, sets up, runs and tears down worktrees — asked of the codebase
                  itself. /jimplement, /jreproduce, reviews and integration branches all follow it.
                </p>
              </div>
              <UBadge :color="STATE_BADGE[state].color" variant="subtle">{{ STATE_BADGE[state].label }}</UBadge>
              <UBadge v-if="guide?.verified" color="success" variant="outline" size="sm">verified</UBadge>
              <UBadge v-else-if="guide" color="warning" variant="outline" size="sm">unverified</UBadge>
            </div>
          </template>

          <div class="space-y-4">
            <p v-if="!guide" class="text-sm text-muted">
              No guide yet. The kickoff runs an agent in this repo that reads how it's built, asks you in its
              herdr pane for anything the repo can't say (secrets, services, ports), proves the recipe on a
              throwaway worktree, and records it here.
            </p>

            <div v-else class="space-y-2 text-sm">
              <div class="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
                <span>Updated {{ when(guide.updatedAt) }}<template v-if="guide.author"> by {{ guide.author }}</template></span>
                <span>
                  Worktrees live in
                  <span class="font-mono text-default">{{ guide.root || 'wherever the guide says' }}</span>
                </span>
                <span>{{ guide.sources.length }} source file{{ guide.sources.length === 1 ? '' : 's' }} watched</span>
              </div>
              <UAlert
                v-if="state === 'stale'"
                color="warning"
                variant="subtle"
                icon="i-lucide-file-diff"
                title="Files the guide rests on have changed since it was written"
                :description="`${current.worktree.changed.join(', ')} — re-run the kickoff to bring it up to date.`"
              />
              <button
                type="button"
                class="flex items-center gap-1.5 text-xs text-primary hover:underline"
                @click="showGuide = !showGuide"
              >
                <UIcon :name="showGuide ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
                {{ showGuide ? 'Hide the guide' : 'Read the guide' }}
              </button>
              <div
                v-if="showGuide"
                class="jx-prose jx-prose-sm rounded-lg border border-default bg-elevated/30 px-4 py-3"
                v-html="render(guide.body)"
              />
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <UTooltip text="Dispatch the kickoff into a herdr tab in this codebase's workspace — it's HITL, so it gets its own tab">
                <UButton
                  icon="i-lucide-terminal"
                  size="sm"
                  :disabled="!herdrUp"
                  :loading="kickingOff === current.path"
                  @click="runKickoff(current)"
                >
                  {{ guide ? 'Re-run kickoff' : 'Run kickoff' }} in herdr
                </UButton>
              </UTooltip>
              <UButton icon="i-lucide-copy" size="sm" color="neutral" variant="soft" @click="copyKickoff(current)">
                Copy prompt
              </UButton>
              <UButton
                v-if="guide"
                icon="i-lucide-trash-2"
                size="sm"
                color="neutral"
                variant="ghost"
                @click="clearGuide(current)"
              >
                Clear guide
              </UButton>
              <span v-if="!herdrUp" class="text-xs text-muted">herdr isn't running — copy the prompt instead.</span>
            </div>

            <!-- Connected branches -->
            <div v-if="current.worktreeLinks.length" class="space-y-2 border-t border-default pt-4">
              <h3 class="text-xs font-semibold uppercase tracking-wide text-dimmed">Connected branches</h3>
              <div class="divide-y divide-default overflow-hidden rounded-lg border border-default">
                <div v-for="link in current.worktreeLinks" :key="link.branch" class="space-y-1 px-3 py-2.5">
                  <div class="flex flex-wrap items-center gap-2 text-sm">
                    <UIcon name="i-lucide-git-branch" class="size-4 text-muted" />
                    <span class="font-mono text-xs">{{ link.branch }}</span>
                    <NuxtLink
                      v-for="p in projectsOn(link.branch)"
                      :key="p.id"
                      :to="`/projects/${p.key}`"
                      class="text-xs text-primary hover:underline"
                    >
                      {{ p.key }}
                    </NuxtLink>
                    <span class="ml-auto truncate font-mono text-xs text-muted">{{ link.path }}</span>
                  </div>
                  <div v-if="link.notes" class="jx-prose jx-prose-sm text-muted" v-html="render(link.notes)" />
                </div>
              </div>
            </div>
          </div>
        </UCard>

        <!-- ── Fleet ── -->
        <UCard>
          <template #header>
            <div class="flex flex-wrap items-center gap-3">
              <UIcon name="i-lucide-server" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Fleet</h2>
                <p class="text-xs text-muted">
                  How jTicket sees and drives this codebase's local dev environments — two commands the codebase answers:
                  one prints the environments, one runs an action on one. The Fleet page is the view over them.
                </p>
              </div>
              <UBadge :color="STATE_BADGE[fleetState].color" variant="subtle">{{ fleetState === 'missing' ? 'No record yet' : STATE_BADGE[fleetState].label }}</UBadge>
              <UBadge v-if="fleet?.verified" color="success" variant="outline" size="sm">verified</UBadge>
              <UBadge v-else-if="fleet" color="warning" variant="outline" size="sm">unverified</UBadge>
            </div>
          </template>

          <div class="space-y-4">
            <p v-if="!fleet" class="text-sm text-muted">
              No record yet, so the Fleet page shows only what jTicket can see by itself: git worktrees and compose
              containers, read-only. The setup runs an agent in this repo that reads the worktree guide, wraps the
              commands the repo already has, asks you before it adds anything, and records the two commands here.
            </p>
            <div v-else class="space-y-2 text-sm">
              <div class="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
                <span>Updated {{ when(fleet.updatedAt) }}<template v-if="fleet.author"> by {{ fleet.author }}</template></span>
                <span>{{ fleet.sources.length }} source file{{ fleet.sources.length === 1 ? '' : 's' }} watched</span>
                <span v-if="!fleet.run.length">read-only — no run command</span>
              </div>
              <div class="space-y-1 rounded-lg border border-default bg-elevated/30 px-3 py-2 font-mono text-xs">
                <div><span class="text-dimmed">state</span> {{ fleet.state.join(' ') }}</div>
                <div v-if="fleet.run.length"><span class="text-dimmed">run&nbsp;&nbsp;</span> {{ fleet.run.join(' ') }}</div>
              </div>
              <UAlert
                v-if="fleetState === 'stale'"
                color="warning"
                variant="subtle"
                icon="i-lucide-file-diff"
                title="Files the record rests on have changed since it was written"
                :description="`${current.fleetStanding.changed.join(', ')} — re-run the setup to bring it up to date.`"
              />
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <UTooltip text="Dispatch the fleet setup into a herdr tab in this codebase's workspace — it's HITL, so it gets its own tab">
                <UButton icon="i-lucide-terminal" size="sm" :disabled="!herdrUp" :loading="settingUpFleet === current.path" @click="runFleetSetup(current)">
                  {{ fleet ? 'Re-run setup' : 'Run setup' }} in herdr
                </UButton>
              </UTooltip>
              <UButton icon="i-lucide-copy" size="sm" color="neutral" variant="soft" @click="copyFleetSetup(current)">Copy prompt</UButton>
              <UButton icon="i-lucide-server" size="sm" color="neutral" variant="soft" to="/fleet">Open the Fleet page</UButton>
              <UButton v-if="fleet" icon="i-lucide-trash-2" size="sm" color="neutral" variant="ghost" @click="clearFleetRecord(current)">
                Clear record
              </UButton>
            </div>
          </div>
        </UCard>

        <!-- ── Monitors ── -->
        <UCard>
          <template #header>
            <div class="flex flex-wrap items-center gap-3">
              <UIcon name="i-lucide-radar" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Monitors</h2>
                <p class="text-xs text-muted">
                  Repeatable checks of what this codebase runs on (hosting, error tracking, security scanning…) and of the
                  code itself. An agent explores the codebase to write each one's recipe; runs report into jTicket.
                </p>
              </div>
              <UBadge v-if="monitors.length" color="primary" variant="subtle" size="sm">{{ monitors.length }}</UBadge>
            </div>
          </template>
          <div class="space-y-4">
            <p v-if="!monitors.length" class="text-sm text-muted">
              None yet. Discover runs an agent in this repo that reads what it deploys to and reports to, proposes the
              monitors worth having in its herdr pane, and sets up the ones you pick.
            </p>
            <div v-else class="divide-y divide-default overflow-hidden rounded-lg border border-default">
              <div v-for="m in monitors" :key="m.id" class="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span class="font-mono text-xs text-muted">{{ m.key }}</span>
                <span class="font-medium">{{ m.name }}</span>
                <UBadge v-if="m.tool" color="neutral" variant="subtle" size="sm">{{ m.tool }}</UBadge>
                <UBadge v-if="m.settingUp" color="info" variant="subtle" size="sm">setting up</UBadge>
                <UBadge v-else-if="m.state === 'draft'" color="neutral" variant="subtle" size="sm">draft</UBadge>
                <UBadge v-else-if="m.state === 'stale'" color="warning" variant="subtle" size="sm">stale</UBadge>
                <UBadge v-if="m.lastRun" :color="RUN_STATUS_META[m.lastRun.status].color" variant="subtle" size="sm" class="ml-auto">
                  {{ RUN_STATUS_META[m.lastRun.status].label }} · {{ runAgo(m.lastRun.reportedAt) }}
                </UBadge>
                <span v-else class="ml-auto text-xs text-muted">not run yet</span>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <UButton icon="i-lucide-radar" size="sm" to="/monitors">Open Monitors</UButton>
              <UTooltip text="Dispatch the discovery into a herdr tab in this codebase's workspace — it proposes monitors there and waits for your pick">
                <UButton icon="i-lucide-telescope" size="sm" color="neutral" variant="soft" :disabled="!herdrUp" :loading="monitorBusy === 'discover'" @click="discoverMonitors()">
                  Discover monitors in herdr
                </UButton>
              </UTooltip>
              <span class="text-xs text-muted">Their hand-offs are under Prompts → Monitors, below.</span>
            </div>
          </div>
        </UCard>

        <!-- ── Prompts ── -->
        <UCard>
          <template #header>
            <div class="flex items-center gap-3">
              <UIcon name="i-lucide-message-square-code" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Prompts</h2>
                <p class="text-xs text-muted">
                  What this codebase's hand-offs say. First answer wins:
                  <span class="whitespace-nowrap font-mono">ticket → project → these →
                    <NuxtLink to="/prompts" class="text-primary hover:underline">global defaults</NuxtLink> → built-in</span>.
                </p>
              </div>
              <UBadge v-if="Object.keys(current.prompts).length" color="primary" variant="subtle" size="sm">
                {{ Object.keys(current.prompts).length }} overridden
              </UBadge>
            </div>
          </template>
          <PromptEditor scope="codebase" :codebase="current" />
        </UCard>

        <!-- ── Decision register ── -->
        <UCard>
          <template #header>
            <div class="flex items-center gap-3">
              <UIcon name="i-lucide-book-marked" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Decision register</h2>
                <p class="text-xs text-muted">
                  What you have decided about how work is cut into builds here, and what counts as high risk. The sessions that plan — a ticket plan, a plan's Figure-outs, a run plan —
                  read it before they ask you, and write down what you newly decide. It informs them; a session still asks about anything it doesn't settle.
                </p>
              </div>
              <UBadge v-if="registerCount" color="primary" variant="subtle" size="sm">{{ registerCount }}</UBadge>
            </div>
          </template>
          <DecisionRegister :key="current.path" :repo="current.path" @count="registerCount = $event" />
        </UCard>

        <!-- ── Verification ── -->
        <UCard>
          <template #header>
            <div class="flex items-center gap-3">
              <UIcon name="i-lucide-shield-check" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Verification</h2>
                <p class="text-xs text-muted">
                  The most any check jTicket asks for here may run — merge sweeps, gate sweeps, a graph's merge-down and every ticket's checks before its PR.
                  Say what this codebase's light check is (its commands, how to filter tests) in the worktree guide.
                </p>
              </div>
              <UBadge v-if="current.verifyCeiling === 'light'" color="primary" variant="subtle" size="sm">Light only</UBadge>
            </div>
          </template>
          <div class="grid gap-2 sm:grid-cols-2">
            <button
              v-for="v in ceilingItems"
              :key="v.value"
              type="button"
              class="rounded-md border px-3 py-2 text-left transition disabled:opacity-60"
              :class="current.verifyCeiling === v.value ? 'border-primary bg-primary/5 ring-1 ring-primary/40' : 'border-default hover:bg-elevated/50'"
              :aria-pressed="current.verifyCeiling === v.value"
              :disabled="savingCeiling"
              @click="pickCeiling(v.value)"
            >
              <span class="flex items-center gap-1.5 text-sm font-medium"><UIcon :name="v.value === 'light' ? 'i-lucide-feather' : 'i-lucide-shield-check'" class="size-4" :class="current.verifyCeiling === v.value ? 'text-primary' : 'text-muted'" />{{ v.label }}</span>
              <span class="mt-0.5 block text-xs text-muted">{{ v.hint }}</span>
            </button>
          </div>
        </UCard>

        <!-- ── Verification rules ── -->
        <UCard>
          <template #header>
            <div class="flex items-center gap-3">
              <UIcon name="i-lucide-flask-conical" class="size-4 text-muted" />
              <div class="min-w-0 flex-1">
                <h2 class="text-sm font-semibold">Verification rules</h2>
                <p class="text-xs text-muted">
                  Commands the <NuxtLink to="/analytics" class="text-primary hover:underline">analytics</NuxtLink> count as test, lint, typecheck, guards or build runs in this codebase,
                  on top of the built-in runners. Matched against the whole Bash command.
                </p>
              </div>
              <UBadge v-if="current.verificationRules?.length" color="primary" variant="subtle" size="sm">{{ current.verificationRules.length }}</UBadge>
            </div>
          </template>
          <VerificationRulesEditor :codebase="current" />
        </UCard>
      </template>
    </UContainer>
  </div>
</template>
