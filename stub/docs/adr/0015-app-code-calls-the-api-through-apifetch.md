# App code calls the API through `apiFetch`

App code calls the API through one named function, `apiFetch`, exported from
`app/utils/api-fetch.ts` and auto-imported. The global `$fetch` stays Nuxt's
own, unwrapped.

- `apiFetch` forwards to one ofetch instance, which the `api-fetch` plugin
  (`app/plugins/00.api-fetch.ts`) builds with `$fetch.create(…)` and installs.
  It keeps the typed routes `$fetch` has. It throws when a call comes before
  the plugin installs the instance, which only a module-level call during boot
  can do. It is a plain function: no app code uses `.raw` or `.create`.
- Every header or hook the app's own requests need goes on that instance, in
  one place, and reaches every read and write at once. The instance carries no
  options yet.
- The plugin assigns nothing to `globalThis.$fetch` and provides nothing. A
  dev-HMR re-run builds a new instance on the same unwrapped global, so one
  layer of options remains.
- The two `useFetch` calls, in `useQuery` and `usePaginatedQuery`, pass
  `$fetch: apiFetch`.
- A spec stubs the API with `stubApiFetch(mock)` (`test/nuxt/stub-api-fetch.ts`),
  which swaps the installed instance; the frontend suite's setup puts it back
  after each test (`test/setup/restore-api-fetch.ts`).

## Why not the global

From Nuxt 4.5, `$fetch` is an auto-import from `#build/fetch` that captures the
global when the entry loads, before any plugin runs, and `useFetch` defaults to
the same captured value. A plugin that replaces the global then wraps nothing,
and fails silently: no header goes out, and no hook runs. Nuxt's docs call
`$fetch` "intentionally not globally configurable".

## Considered options

- **Replace the global, and pin Nuxt below 4.5.** Rejected. It defers the
  upgrade and keeps a mechanism Nuxt documents as unsupported.
- **A `$api` provided on the Nuxt app (`useNuxtApp().$api`).** Rejected. Every
  call site needs the Nuxt context, and a mutation called from a callback
  outside setup has lost it.
- **`createUseFetch` and a custom `useApiFetch`.** Rejected for now. Two
  `useFetch` sites do not need a factory.

## Consequences

- `global-fetch-guard` (`bin/lib/global-fetch-guard.ts`, run by `check`) fails
  a bare `$fetch`, a `globalThis.$fetch`, a `vi.stubGlobal('$fetch'` and an
  unregistered `useFetch` or `useLazyFetch` call under `app/` and `layers/`;
  under `test/nuxt/` it fails only a `vi.stubGlobal('$fetch'`.
- `server/` is out of scope: Nitro's `$fetch` there is a different thing.
