---
name: components-auto-imports
description: Auto-imported components, lazy loading, and hydration strategies
---

# Components Auto-imports

Nuxt automatically imports Vue components from `app/components/` directory.

## Naming Conventions

Component names include directory path:

```
components/
├── base/
│   └── Button.vue       → <BaseButton />
├── form/
│   ├── Input.vue        → <FormInput />
│   └── Select.vue       → <FormSelect />
└── ui/
    └── modal/
        └── Dialog.vue   → <UiModalDialog />
```

## Lazy Loading

Prefix with `Lazy` for dynamic imports:

```vue
<script setup lang="ts">
const showChart = ref(false)
</script>

<template>
  <LazyHeavyChart v-if="showChart" />
  <button @click="showChart = true">
    Show Chart
  </button>
</template>
```

## Lazy Hydration Strategies

Control when lazy components become interactive:

```vue
<!-- Hydrate when component enters viewport -->
<LazyComments hydrate-on-visible />

<!-- Hydrate when browser is idle -->
<LazyAnalytics hydrate-on-idle />

<!-- Hydrate on user interaction -->
<LazyDropdown hydrate-on-interaction />

<!-- Hydrate when media query matches -->
<LazyMobileMenu hydrate-on-media-query="(max-width: 768px)" />

<!-- Hydrate after delay -->
<LazyAds :hydrate-after="3000" />

<!-- Hydrate on condition -->
<LazyEditor :hydrate-when="isReady" />

<!-- Never hydrate (static only) -->
<LazyStaticFooter hydrate-never />
```

## Client/Server Components

```
components/
├── BrowserChart.client.vue   → Only rendered in browser
├── ServerMarkdown.server.vue → Rendered on server, not hydrated
├── Comments.client.vue       → Browser version
└── Comments.server.vue       → SSR version (paired)
```

## Dynamic Components

```vue
<script setup lang="ts">
import { SomeComponent } from '#components'

const dynamicComponent = resolveComponent('MyButton')
</script>

<template>
  <component :is="dynamicComponent" />
</template>
```

## Direct Imports

Bypass auto-imports when needed:
```vue
<script setup lang="ts">
import { LazyMountainsList, NuxtLink } from '#components'
</script>
```

<!--
Source references:
- https://nuxt.com/docs/guide/directory-structure/components
-->
