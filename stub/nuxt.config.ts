import tailwindcss from '@tailwindcss/vite'
import { allowedHostsFor } from './bin/lib/app.js'
import { E2E_BUILD_DIR_ENV } from './shared/e2e-build-dir'

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  // The E2E dev server builds into a directory of its own, so it never rewrites
  // the `.nuxt/` that the vitest suites read beside it: shared/e2e-build-dir.ts.
  buildDir: process.env[E2E_BUILD_DIR_ENV] || undefined,
  // SPA mode (no server-side rendering). The Nitro server still serves the
  // app shell and the /api routes; only HTML rendering moves to the client.
  ssr: false,
  devtools: { enabled: false },
  // The UI layer: the app's components and the vocabulary they take, and its
  // stylesheet, which brings in Tailwind 4. No component library: an app that
  // wants one adds it.
  extends: ['./layers/ui'],
  css: ['~~/layers/ui/app/assets/main.css'],
  app: {
    head: {
      // The SPA shell's own title. With `ssr: false` nothing in `<head>` is
      // server-rendered from a page, so without a default here every route
      // opens with a blank tab until the client mounts and a page's `useHead`
      // lands. Pages that want a fuller title override it.
      title: 'stubapp',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      ],
    },
  },
  vite: {
    plugins: [tailwindcss()],
    // The production client build drops every `debugger` and every console
    // call the minifier can see: a call on the global `console`, written as
    // code. A call through another name, or one inside a string, is out of
    // its sight. Vite 8's minifier is Oxc, inside Rolldown, so the drop is
    // stated here, for the client build only: the server keeps its logs.
    // Naming `minify` as an object replaces the default, so `mangle` is
    // restated.
    $client: {
      build: {
        rolldownOptions: {
          output: {
            minify: { compress: { dropConsole: true, dropDebugger: true }, mangle: true },
          },
        },
      },
    },
    server: {
      // The dev server is reached through Caddy on the checkout's own host,
      // the host of the URL `.env` names as APP_URL, and on any name under it
      // (the Caddyfile's own site blocks).
      allowedHosts: allowedHostsFor(process.env.APP_URL),
    },
  },
  modules: [
    '@nuxt/test-utils',
  ],
  runtimeConfig: {
    // Every query's connection string. Required in every environment
    // (server/utils/required-config.ts): NUXT_DATABASE_URL, which compose sets.
    databaseUrl: '',
    // The app's address, scheme and all: where the HTTPS redirect sends plain
    // HTTP (server/middleware/httpsRedirect.ts). Required in production:
    // NUXT_APP_URL, which compose sets from `.env`'s APP_URL.
    appUrl: '',
  },
  typescript: {
    tsConfig: {
      compilerOptions: {
        useUnknownInCatchVariables: true,
      },
    },
  },
})
