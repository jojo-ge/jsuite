---
name: ssr-best-practices
description: Avoiding SSR context leaks, hydration mismatches, and proper composable usage
---

# SSR Best Practices

## The "Nuxt Instance Unavailable" Error

Occurs when calling Nuxt composables outside the proper context.

```ts
// ❌ Wrong - called at module level, no Nuxt context
const config = useRuntimeConfig()
export function useMyComposable() {
  return config.public.apiBase
}

// ✅ Correct - called inside the composable
export function useMyComposable() {
  const config = useRuntimeConfig()
  return config.public.apiBase
}
```

**Valid contexts:** `<script setup>`, `setup()`, `defineNuxtPlugin()`, `defineNuxtRouteMiddleware()`

## Avoid State Leaks Between Requests

```ts
// ❌ Shared between ALL requests on server
const globalState = ref({ user: null })
export function useUser() {
  return globalState
}

// ✅ Request-isolated state
export function useUser() {
  return useState('user', () => ({ user: null }))
}
```

On the server, module-level state persists across requests, causing data leaks between users and security vulnerabilities.

## Hydration Mismatch Prevention

```vue
<script setup>
// ❌ localStorage doesn't exist on server
const theme = localStorage.getItem('theme') || 'light'

// ✅ useCookie works on both server and client
const theme = useCookie('theme', { default: () => 'light' })
</script>
```

```vue
<script setup>
const randomValue = useState('random', () => Math.random())
</script>

<template>
  <!-- ❌ Random values differ between server and client -->
  <div>{{ Math.random() }}</div>

  <!-- ✅ Generated once on server, hydrated on client -->
  <div>{{ randomValue }}</div>
</template>
```

```vue
<template>
  <!-- ❌ window doesn't exist on server -->
  <div v-if="window?.innerWidth > 768">
    Desktop
  </div>

  <!-- ✅ Use CSS media queries or ClientOnly -->
  <div class="hidden md:block">
    Desktop
  </div>
  <ClientOnly>
    <ResponsiveComponent />
    <template #fallback>
      Loading...
    </template>
  </ClientOnly>
</template>
```

## Browser-only Code

```vue
<script setup>
if (import.meta.client) {
  window.addEventListener('scroll', handleScroll)
}

onMounted(() => {
  // Safe - only runs on client after hydration
  el.value?.focus()
  initThirdPartyLib()
})

// Dynamic imports for browser libraries
onMounted(async () => {
  const { Chart } = await import('chart.js')
  new Chart(canvas.value, config)
})
</script>
```

## Server-only Code

```vue
<script setup>
if (import.meta.server) {
  const secrets = useRuntimeConfig().apiSecret
}
</script>
```

## Async Composable Patterns

```vue
<script setup>
// ❌ Context lost after await
await someAsyncOperation()
const route = useRoute() // May fail

// ✅ Get all composables before any await
const route = useRoute()
const config = useRuntimeConfig()
await someAsyncOperation()
</script>
```

## Plugin Best Practices

```ts
// plugins/analytics.client.ts — client only
export default defineNuxtPlugin(() => {
  initAnalytics()
})

// plugins/server-init.server.ts — server only
export default defineNuxtPlugin(() => {
  initServerConnections()
})

// Provide/Inject pattern
export default defineNuxtPlugin(() => {
  const api = createApiClient()
  return {
    provide: { api },
  }
})
```

```vue
<script setup>
const { $api } = useNuxtApp()
const data = await $api.get('/users')
</script>
```

## Third-party Library Integration

```vue
<script setup>
// ❌ Breaks SSR
import SomeLibrary from 'browser-only-lib'

// ✅ Dynamic import
let library: typeof import('browser-only-lib')
onMounted(async () => {
  library = await import('browser-only-lib')
  library.init()
})
</script>
```

## Common SSR Error Messages

| Error | Cause |
|-------|-------|
| "Nuxt instance unavailable" | Composable called outside setup context |
| "Hydration mismatch" | Server/client HTML differs |
| "window is not defined" | Browser API used during SSR |
| "document is not defined" | DOM access during SSR |

<!--
Source references:
- https://nuxt.com/docs/guide/concepts/rendering
- https://nuxt.com/docs/getting-started/state-management
-->
