---
name: routing
description: File-based routing, dynamic routes, navigation, and middleware in Nuxt
---

# Routing

Nuxt uses file-system routing based on vue-router. Files in `app/pages/` automatically create routes.

## Dynamic Routes

```
pages/
├── users/
│   └── [id].vue       → /users/:id
├── posts/
│   └── [...slug].vue  → /posts/* (catch-all)
└── [[optional]].vue   → /:optional? (optional param)
```

Access route parameters:
```vue
<script setup lang="ts">
const route = useRoute()
console.log(route.params.id)
</script>
```

## Navigation

### NuxtLink Component

```vue
<template>
  <NuxtLink to="/">
    Home
  </NuxtLink>
  <NuxtLink :to="{ name: 'posts-id', params: { id: 1 } }">
    Post 1
  </NuxtLink>
</template>
```

### Programmatic Navigation

```vue
<script setup lang="ts">
function goToPost(id: number) {
  navigateTo(`/posts/${id}`)
}
</script>
```

## Route Middleware

### Named Middleware

```ts
// middleware/auth.ts
export default defineNuxtRouteMiddleware((to, from) => {
  const isAuthenticated = false
  if (!isAuthenticated) {
    return navigateTo('/login')
  }
})
```

Apply to pages:
```vue
<script setup lang="ts">
definePageMeta({
  middleware: 'auth',
})
</script>
```

### Global Middleware

Name files with `.global` suffix:
```ts
// middleware/logging.global.ts
export default defineNuxtRouteMiddleware((to, from) => {
  console.log('Navigating to:', to.path)
})
```

## Page Meta

```vue
<script setup lang="ts">
definePageMeta({
  title: 'My Page',
  layout: 'custom',
  middleware: 'auth',
  validate: (route) => {
    return /^\d+$/.test(route.params.id as string)
  },
})
</script>
```

## Layouts

Define layouts in `app/layouts/`:

```vue
<!-- layouts/default.vue -->
<template>
  <div>
    <header>Header</header>
    <slot />
    <footer>Footer</footer>
  </div>
</template>
```

Use in pages:
```vue
<script setup lang="ts">
definePageMeta({ layout: 'admin' })
</script>
```

## Navigation Hooks

```vue
<script setup lang="ts">
onBeforeRouteLeave((to, from) => {
  const answer = window.confirm('Leave?')
  if (!answer)
    return false
})

onBeforeRouteUpdate((to, from) => {
  // Route changes but component is reused
})
</script>
```

<!--
Source references:
- https://nuxt.com/docs/getting-started/routing
- https://nuxt.com/docs/guide/directory-structure/middleware
-->
