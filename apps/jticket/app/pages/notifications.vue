<script setup lang="ts">
// System notifications — which of them this machine gets (GET/PUT
// /api/notifications; the settings live in .data/jticket/notifications.json,
// not in a browser: the server sends them, tab open or not), and a button
// that sends one now. What is worth a notification is app/utils/notifications.ts.
import { DEFAULT_NOTIFICATION_SETTINGS, NOTICE_CATEGORIES, type NoticeCategory, type NotificationSettings } from '~/utils/notifications'

useHead({ title: 'Notifications' })

interface AppState { ready: boolean; building: boolean; error: string }
interface Answer { settings: NotificationSettings; off: string; app: AppState }
interface TestAnswer { ok: boolean; via: 'app' | 'osascript' | 'none'; why: string; app: AppState }

const toast = useToast()
const { mark } = useLogo()

const settings = ref<NotificationSettings>(structuredClone(DEFAULT_NOTIFICATION_SETTINGS))
const off = ref('')
const app = ref<AppState>({ ready: false, building: false, error: '' })
const loaded = ref(false)

function take(a: Answer) {
  settings.value = a.settings
  off.value = a.off
  app.value = a.app
}

async function load() {
  take(await $fetch<Answer>('/api/notifications'))
  loaded.value = true
}
onMounted(() => { load().catch(() => {}) })

async function save(patch: Partial<Pick<NotificationSettings, 'enabled' | 'sound'>> & { kinds?: Partial<Record<NoticeCategory, boolean>> }) {
  try {
    take(await $fetch<Answer>('/api/notifications', { method: 'PUT', body: patch }))
  } catch (err) {
    toast.add({ title: 'Could not save', description: String((err as Error).message ?? err), color: 'error' })
    await load().catch(() => {})
  }
}

const testing = ref(false)
const tested = ref<TestAnswer | null>(null)
async function sendTest() {
  testing.value = true
  tested.value = null
  try {
    tested.value = await $fetch<TestAnswer>('/api/notifications/test', { method: 'POST' })
    app.value = tested.value.app
  } catch (err) {
    tested.value = { ok: false, via: 'none', why: String((err as Error).message ?? err), app: app.value }
  } finally {
    testing.value = false
  }
}

// macOS's own page for the notifier app's permission (its bundle id is notifier/Info.plist's).
const SYSTEM_SETTINGS = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=local.jticket.notifier'

// How the last test went, in words.
const verdict = computed(() => {
  const t = tested.value
  if (!t) return null
  if (t.ok && t.via === 'app') return { color: 'success' as const, text: 'Sent as jTicket. A click on it shows Running in the jTicket tab you have open.' }
  if (t.ok) return { color: 'warning' as const, text: `Sent through osascript instead — it shows as Script Editor, and a click goes nowhere. ${t.why}` }
  return { color: 'error' as const, text: `Nothing was sent. ${t.why}` }
})
</script>

<template>
  <div class="min-h-screen bg-default">
    <UContainer class="max-w-3xl space-y-6 py-6">
      <div>
        <h1 class="text-xl font-semibold">Notifications</h1>
        <p class="mt-1 text-sm text-muted">
          macOS notifications from jTicket itself — sent by the server, so they arrive with no tab open.
          A click shows the ticket or project in the jTicket tab you already have open, or takes you to the herdr pane that is asking.
        </p>
      </div>

      <UAlert
        v-if="loaded && off"
        color="neutral"
        variant="subtle"
        icon="i-lucide-bell-off"
        title="This jTicket sends no notifications"
        :description="off"
      />

      <div class="space-y-4 rounded-lg border border-default p-4">
        <USwitch
          :model-value="settings.enabled"
          :disabled="!loaded"
          label="Send notifications"
          description="Off silences every kind below."
          @update:model-value="(v: boolean) => save({ enabled: v })"
        />
        <USwitch
          :model-value="settings.sound"
          :disabled="!loaded || !settings.enabled"
          label="Sound when something waits on you"
          description="Ticket starts and finishes are always silent."
          @update:model-value="(v: boolean) => save({ sound: v })"
        />
      </div>

      <div class="space-y-4 rounded-lg border border-default p-4">
        <h2 class="text-sm font-semibold">What to be told about</h2>
        <USwitch
          v-for="c in NOTICE_CATEGORIES"
          :key="c.key"
          :model-value="settings.kinds[c.key]"
          :disabled="!loaded || !settings.enabled"
          :label="c.label"
          :description="c.hint"
          @update:model-value="(v: boolean) => save({ kinds: { [c.key]: v } })"
        />
      </div>

      <div class="space-y-3 rounded-lg border border-default p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex min-w-0 items-center gap-3">
            <AppLogo :size="32" label="" />
            <div class="min-w-0">
              <h2 class="text-sm font-semibold">Send a test</h2>
              <p class="text-xs text-muted">
                Notifications wear the mark picked on <NuxtLink to="/logo" class="text-primary hover:underline">Logo</NuxtLink>
                ({{ mark.name }}); a test, or any change here, carries a new pick over.
              </p>
            </div>
          </div>
          <UButton icon="i-lucide-bell-ring" :loading="testing" :disabled="!loaded || !!off" @click="sendTest">
            Send test notification
          </UButton>
        </div>
        <p v-if="testing" class="text-xs text-muted">
          The first one makes macOS ask whether jTicket may send notifications — answer its prompt (top right of the screen).
        </p>
        <UAlert v-if="verdict" :color="verdict.color" variant="subtle" :description="verdict.text" />
        <p v-if="tested && tested.via !== 'app'" class="text-xs text-muted">
          To let jTicket send its own:
          <a :href="SYSTEM_SETTINGS" class="text-primary hover:underline">open System Settings → Notifications → jTicket</a>
          and turn on Allow notifications, then send another test.
        </p>
        <p v-if="app.building" class="text-xs text-muted">Building the notifier app — until it is ready, notifications go out through osascript.</p>
        <p v-else-if="app.error" class="text-xs text-warning">
          The notifier app could not be built, so notifications show as Script Editor: {{ app.error }}
        </p>
      </div>
    </UContainer>
  </div>
</template>
