---
name: data-fetching-best-practices
description: Patterns and best practices for efficient data fetching in Nuxt
---

# Data Fetching Best Practices

## Choose the Right Tool

| Scenario | Use |
|----------|-----|
| Component initial data | `useFetch` or `useAsyncData` |
| User interactions (clicks, forms) | `$fetch` |
| Third-party SDK/API | `useAsyncData` with custom function |
| Multiple parallel requests | `useAsyncData` with `Promise.all` |

## Await vs Non-Await

### With `await` — Blocking Navigation

```vue
<script setup lang="ts">
// Navigation waits until data is fetched
const { data } = await useFetch('/api/posts')
</script>
```

### Without `await` — Non-Blocking (Lazy)

```vue
<script setup lang="ts">
const { data, status } = useFetch('/api/posts', { lazy: true })
</script>

<template>
  <div v-if="status === 'pending'">
    Loading...
  </div>
  <div v-else>
    {{ data }}
  </div>
</template>
```

| Pattern | Use Case |
|---------|----------|
| `await useFetch()` | Critical data needed for SEO/initial render |
| `useFetch({ lazy: true })` | Non-critical data, better perceived performance |

## Avoid Double Fetching

```vue
<script setup lang="ts">
// ❌ Fetches TWICE: once on server, once on client
const data = await $fetch('/api/posts')

// ✅ Fetches on server, hydrates on client
const { data } = await useFetch('/api/posts')
</script>
```

## Use Explicit Cache Keys

```vue
<script setup lang="ts">
// ✅ Explicit key for predictable caching
const { data } = await useAsyncData('posts', () => fetchPosts())

// Dynamic keys for parameterized data
const route = useRoute()
const { data: post } = await useAsyncData(
  `post-${route.params.id}`,
  () => fetchPost(route.params.id),
)
</script>
```

## Handle Loading States

```vue
<script setup lang="ts">
const { data, status, error } = await useFetch('/api/posts')
</script>

<template>
  <div v-if="status === 'pending'">
    <SkeletonLoader />
  </div>
  <div v-else-if="error">
    <ErrorMessage :error="error" />
  </div>
  <div v-else>
    <PostList :posts="data" />
  </div>
</template>
```

## Lazy Fetching for Non-critical Data

```vue
<script setup lang="ts">
const id = useRoute().params.id

// Critical — blocks navigation
const { data: post } = await useFetch(`/api/posts/${id}`)

// Non-critical — doesn't block
const { data: comments, status } = useFetch(`/api/posts/${id}/comments`, { lazy: true })
</script>

<template>
  <article>
    <h1>{{ post?.title }}</h1>
    <p>{{ post?.content }}</p>
  </article>

  <section v-if="status === 'pending'">
    Loading comments...
  </section>
  <CommentList v-else :comments="comments" />
</template>
```

## Minimize Payload Size

```vue
<script setup lang="ts">
// pick for simple filtering
const { data } = await useFetch('/api/users', {
  pick: ['id', 'name', 'avatar'],
})

// transform for complex transformations
const { data } = await useFetch('/api/posts', {
  transform: posts => posts.map(post => ({
    id: post.id,
    title: post.title,
    excerpt: post.content.slice(0, 100),
  })),
})
</script>
```

## Parallel Fetching

```vue
<script setup lang="ts">
const [{ data: user }, { data: posts }] = await Promise.all([
  useFetch('/api/user'),
  useFetch('/api/posts'),
])
</script>
```

## Efficient Refresh

```vue
<script setup lang="ts">
const page = ref(1)
const category = ref('all')

const { data } = await useFetch('/api/posts', {
  query: { page, category },
  watch: [page, category], // Auto-refresh when these change
})
</script>
```

## Conditional Fetching

```vue
<script setup lang="ts">
const userId = ref<string | null>(null)

const { data, execute } = useFetch(() => `/api/users/${userId.value}`, {
  immediate: false,
})

function loadUser(id: string) {
  userId.value = id
  execute()
}
</script>
```

## Error Handling

```vue
<script setup lang="ts">
const { data, error, refresh } = await useFetch('/api/posts')

watch(error, (err) => {
  if (err) {
    console.error('Fetch failed:', err)
  }
}, { immediate: true })
</script>

<template>
  <div v-if="error">
    <p>Failed to load: {{ error.message }}</p>
    <button @click="refresh()">
      Retry
    </button>
  </div>
</template>
```

## Shared Data Across Components

```vue
<!-- ComponentA.vue -->
<script setup lang="ts">
const { data } = await useFetch('/api/user', { key: 'current-user' })
</script>

<!-- ComponentB.vue -->
<script setup lang="ts">
const { data: user } = useNuxtData('current-user')
</script>
```

## Avoid useAsyncData for Side Effects

```vue
<script setup lang="ts">
// ❌ Don't trigger side effects
await useAsyncData(() => store.fetchUser())

// ✅ Use callOnce for side effects
await callOnce(async () => {
  await store.fetchUser()
})
</script>
```

<!--
Source references:
- https://nuxt.com/docs/getting-started/data-fetching
- https://nuxt.com/docs/api/composables/use-fetch
-->
