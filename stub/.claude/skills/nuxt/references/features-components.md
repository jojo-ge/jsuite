---
name: built-in-components
description: NuxtLink, NuxtPage, NuxtLayout, and other built-in Nuxt components
---

# Built-in Components

## NuxtLink

Optimized link component with prefetching:

```vue
<template>
  <NuxtLink to="/about">
    About
  </NuxtLink>
  <NuxtLink :to="{ name: 'posts-id', params: { id: 1 } }">
    Post 1
  </NuxtLink>
  <NuxtLink to="https://nuxt.com" external>
    Nuxt
  </NuxtLink>
  <NuxtLink to="/heavy-page" :prefetch="false">
    Heavy Page
  </NuxtLink>
  <NuxtLink to="/dashboard" active-class="text-primary" exact-active-class="font-bold">
    Dashboard
  </NuxtLink>
</template>
```

## NuxtPage

Renders the current page component (used in layouts):

```vue
<!-- app/app.vue -->
<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
```

With page transitions:
```vue
<template>
  <NuxtPage :transition="{ name: 'fade', mode: 'out-in' }" />
</template>
```

## NuxtLayout

Controls layout rendering:

```vue
<template>
  <NuxtLayout :name="layout">
    <NuxtPage />
  </NuxtLayout>
</template>
```

## NuxtLoadingIndicator

Progress bar for page navigation:

```vue
<template>
  <NuxtLoadingIndicator color="#00dc82" :height="3" :duration="2000" />
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
```

## NuxtErrorBoundary

Catch and handle errors in child components:

```vue
<template>
  <NuxtErrorBoundary @error="handleError">
    <ComponentThatMightFail />

    <template #error="{ error, clearError }">
      <div class="error">
        <p>Something went wrong: {{ error.message }}</p>
        <button @click="clearError">
          Try again
        </button>
      </div>
    </template>
  </NuxtErrorBoundary>
</template>
```

## ClientOnly

Render content only on client-side:

```vue
<template>
  <ClientOnly>
    <BrowserOnlyChart :data="chartData" />
    <template #fallback>
      <p>Loading chart...</p>
    </template>
  </ClientOnly>
</template>
```

## DevOnly

Render content only in development:

```vue
<template>
  <DevOnly>
    <DebugPanel />
  </DevOnly>
</template>
```

## NuxtImg and NuxtPicture

Optimized images (requires `@nuxt/image` module):

```vue
<template>
  <NuxtImg src="/images/hero.jpg" width="800" height="600" />
  <NuxtImg
    src="/images/hero.jpg"
    sizes="sm:100vw md:50vw lg:400px"
    :modifiers="{ format: 'webp' }"
  />
</template>
```

## NuxtRouteAnnouncer

Accessibility: announces page changes to screen readers:

```vue
<template>
  <NuxtRouteAnnouncer />
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
```

<!--
Source references:
- https://nuxt.com/docs/api/components
-->
