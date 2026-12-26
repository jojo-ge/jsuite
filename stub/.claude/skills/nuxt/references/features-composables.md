---
name: composables-auto-imports
description: Auto-imported Vue APIs, Nuxt composables, and custom utilities
---

# Composables Auto-imports

Nuxt automatically imports Vue APIs, Nuxt composables, and your custom composables/utilities.

## Built-in Auto-imports

### Vue APIs

```vue
<script setup lang="ts">
// No imports needed - all auto-imported
const count = ref(0)
const doubled = computed(() => count.value * 2)

watch(count, (newVal) => {
  console.log('Count changed:', newVal)
})

onMounted(() => {
  console.log('Component mounted')
})
</script>
```

### Nuxt Composables

```vue
<script setup lang="ts">
const route = useRoute()
const router = useRouter()
const config = useRuntimeConfig()
const appConfig = useAppConfig()

// Data fetching
const { data } = await useFetch('/api/data')
const { data: asyncData } = await useAsyncData('key', () => fetchData())

// State
const state = useState('key', () => 'initial')
const cookie = useCookie('token')

// Head/SEO
useHead({ title: 'My Page' })
useSeoMeta({ description: 'Page description' })

// Request helpers (SSR)
const headers = useRequestHeaders()
const event = useRequestEvent()
const url = useRequestURL()
</script>
```

## Custom Composables (`app/composables/`)

```ts
// composables/useCounter.ts
export function useCounter(initial = 0) {
  const count = ref(initial)
  const increment = () => count.value++
  const decrement = () => count.value--
  return { count, increment, decrement }
}
```

### File Scanning Rules

Only top-level files are scanned:

```
composables/
├── useAuth.ts         → useAuth() ✓
├── useCounter.ts      → useCounter() ✓
├── index.ts           → exports ✓
└── nested/
    └── helper.ts      → NOT auto-imported ✗
```

Re-export nested composables:
```ts
// composables/index.ts
export { useHelper } from './nested/helper'
```

## Utilities (`app/utils/`)

```ts
// utils/date.ts — use dayjs for all date formatting (project convention)
import dayjs from 'dayjs'

export function formatDate(value: string): string {
  return dayjs(value).format('MMMM D, YYYY')
}
```

```vue
<script setup lang="ts">
// Auto-imported from app/utils/
const formatted = formatDate(props.createdAt)
</script>
```

## Server Utils (`server/utils/`)

```ts
// server/utils/db.ts
export function useDb() {
  return createDbConnection()
}
```

Auto-imported in server routes:
```ts
export default defineEventHandler(() => {
  const db = useDb()
  return db.query('SELECT * FROM users')
})
```

## Explicit Imports

Use `#imports` alias when needed:
```vue
<script setup lang="ts">
import { computed, ref, useFetch } from '#imports'
</script>
```

## Composable Context Rules

Nuxt composables must be called in valid context:

```ts
// ❌ Wrong - module level
const config = useRuntimeConfig()
export function useMyComposable() {}
```

```ts
// ✅ Correct - inside function
export function useMyComposable() {
  const config = useRuntimeConfig()
  return { apiBase: config.public.apiBase }
}
```

**Valid contexts:** `<script setup>`, `setup()`, `defineNuxtPlugin()`, `defineNuxtRouteMiddleware()`

<!--
Source references:
- https://nuxt.com/docs/guide/directory-structure/composables
- https://nuxt.com/docs/guide/concepts/auto-imports
-->
