---
name: state-management
description: useState composable and SSR-friendly state management in Nuxt
---

# State Management

Nuxt provides `useState` for SSR-friendly reactive state that persists across components.

## useState

SSR-safe replacement for `ref` that shares state across components:

```vue
<script setup lang="ts">
const counter = useState('counter', () => 0)
</script>

<template>
  <div>
    Counter: {{ counter }}
    <button @click="counter++">
      +
    </button>
  </div>
</template>
```

## Creating Shared State

```ts
// composables/useUser.ts
export function useUser() {
  return useState<User | null>('user', () => null)
}

export function useLocale() {
  return useState('locale', () => 'en')
}
```

## Initializing State with Async Data

```vue
<script setup lang="ts">
const config = useState('site-config')

await callOnce(async () => {
  config.value = await $fetch('/api/config')
})
</script>
```

## Best Practices

### ❌ Don't Define State Outside Setup

```ts
// Causes memory leaks and shared state across requests on server
export const globalState = ref({ user: null })
```

### ✅ Use useState Instead

```ts
export const useGlobalState = () => useState('global', () => ({ user: null }))
```

## Clearing State

```ts
clearNuxtState('counter')
clearNuxtState(['counter', 'user'])
clearNuxtState() // Clear all
```

## State Serialization

`useState` values are serialized to JSON. Avoid functions, classes, symbols, and circular references.

```ts
// ❌ Won't work
useState('fn', () => () => console.log('hi'))

// ✅ Works
useState('data', () => ({ name: 'John', age: 30 }))
```

<!--
Source references:
- https://nuxt.com/docs/getting-started/state-management
- https://nuxt.com/docs/api/composables/use-state
-->
