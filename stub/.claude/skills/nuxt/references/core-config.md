---
name: configuration
description: Nuxt configuration files including nuxt.config.ts, app.config.ts, and runtime configuration
---

# Nuxt Configuration

## nuxt.config.ts

The main configuration file:

```ts
export default defineNuxtConfig({
  devtools: { enabled: true },
  modules: ['@nuxt/ui'],
})
```

### Environment Overrides

```ts
export default defineNuxtConfig({
  $production: {
    routeRules: {
      '/**': { isr: true },
    },
  },
  $development: {},
})
```

## Runtime Config

For values overridden via environment variables:

```ts
export default defineNuxtConfig({
  runtimeConfig: {
    apiSecret: '123', // Server-only
    public: {
      apiBase: '/api', // Exposed to client
    },
  },
})
```

Override with environment variables:
```ini
NUXT_API_SECRET=api_secret_token
NUXT_PUBLIC_API_BASE=https://api.example.com
```

Access in components/composables:
```vue
<script setup lang="ts">
const config = useRuntimeConfig()
// Server: config.apiSecret, config.public.apiBase
// Client: config.public.apiBase only
</script>
```

## App Config

For public tokens determined at build time (not overridable via env vars):

```ts
// app/app.config.ts
export default defineAppConfig({
  title: 'Hello Nuxt',
  theme: {
    dark: true,
    colors: { primary: '#ff0000' },
  },
})
```

## runtimeConfig vs app.config

| Feature | runtimeConfig | app.config |
|---------|--------------|------------|
| Client-side | Hydrated | Bundled |
| Environment variables | Yes | No |
| Reactive | Yes | Yes |
| Hot module replacement | No | Yes |
| Non-primitive JS types | No | Yes |

**Use runtimeConfig** for secrets and values that change per environment.
**Use app.config** for public tokens, theme settings, and non-sensitive config.

## External Tool Configuration

```ts
export default defineNuxtConfig({
  nitro: { /* nitro options */ },
  vite: { /* vite options */ },
  postcss: { /* postcss options */ },
  vue: {
    propsDestructure: true,
  },
})
```

<!--
Source references:
- https://nuxt.com/docs/api/nuxt-config
- https://nuxt.com/docs/guide/going-further/runtime-config
-->
