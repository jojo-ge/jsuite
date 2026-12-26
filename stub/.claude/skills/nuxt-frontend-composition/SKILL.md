---
name: nuxt-frontend-composition
description: Guides how to compose pages and components in this Nuxt app. Pages are thin shells for metadata and data wiring; components are prop-driven and decoupled from fetching/mutations. Use when creating pages, building UI components, deciding where data-fetching belongs, or when the user asks about frontend architecture, page vs component responsibilities, or component extraction.
---

# Frontend Composition

Two rules govern every frontend file:

1. **Pages are thin shells.** A page holds metadata, data wiring and mutation handlers. *Wiring* includes computeds derived from route params, and redirects on them. Everything else moves: view-model computeds, state machines, watchers that are not a redirect, and raw markup beyond one layout wrapper go to a composable or a component.
2. **Components are pure UI** — prop-driven, emit-driven. No `apiFetch`, no data composables. A component reaches behaviour in one of the sanctioned ways below.

The note is the example: two pages, [app/pages/index.vue](app/pages/index.vue) (the list and the new-note form) and [app/pages/notes/[id].vue](app/pages/notes/[id].vue) (one note, edited and deleted), a flow composable, [app/composables/notes/useNoteEditor.ts](app/composables/notes/useNoteEditor.ts), and one component, [UIAppNotesCard.vue](layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue).

**What the example shows, and what it does not yet.** The note page's script is the wiring half done right: it reads the route's id, calls `useNoteEditor`, sets the title and says where a delete lands (`onDeleted: () => navigateTo('/')`); the form's fields, the "Saved" state and the delete's confirm step are the composable's. The card is the component half: a `UINote` and a link in, nothing fetched. Both pages still render their forms and their loading, error and empty states inline, which rule 1 moves into a component under `layers/ui/app/components/App/Notes/`. Copy their wiring, not their templates.

## Page Responsibilities

A page file does exactly these things:

```vue
<script setup lang="ts">
import { useProjectEditor } from '~/composables/projects/useProjectEditor'

// 1. Page metadata
useHead({ title: 'Project' })

// 2. Wiring: the route's id, and the flow composable over the reads and writes
const route = useRoute()
const id = computed(() => route.params.id as string)
const editor = useProjectEditor(id, { onDeleted: () => navigateTo('/projects') })
</script>

<template>
  <!-- 3. Delegate ALL rendering to components -->
  <UIAppProjectsEditor
    :project="editor.project.value"
    :is-loading="editor.isLoading.value"
    :error="editor.error.value"
    :is-saving="editor.isSaving.value"
    @save="editor.save"
    @delete="editor.confirmDelete"
    @retry="editor.refresh()"
  />
</template>
```

A page **never** contains:
- Layout markup beyond one wrapper (`<NuxtLayout>`, or one column `<div>`): a back link in its own `<div>`, a heading block, a card — those are the component's
- Conditional rendering logic (`v-if`/`v-else` chains for loading/error/data)
- State machines (`confirming`, `saved`), or watchers that do anything but redirect: those go to a flow composable in `app/composables/<domain>/` (`useNoteEditor`), which the page calls and binds
- A redirect on fetched data: it lives in the composable that reads the data
- Computed display values (formatting dates, deriving initials, etc.) — date formatting uses the dayjs helpers in [layers/ui/app/utils/date.ts](layers/ui/app/utils/date.ts), never native `Date` methods

## Component Responsibilities

Components own all visual rendering and user interaction. They receive everything they need via props and communicate back via emits.

### Props Contract

A component takes the UI layer's own types ([layers/ui/app/utils/types.ts](layers/ui/app/utils/types.ts)), never a server type: the domain's `types.ts` maps the response into one ([ADR-0004](../../../docs/adr/0004-the-ui-layer-has-its-own-types-and-imports-nothing-from-the-server.md)).

```vue
<script setup lang="ts">
import type { UIProject } from '../../../../utils/types'

interface Props {
  project: UIProject | null
  isLoading: boolean
  error: (Error & { code?: string }) | null
  isSaving?: boolean
}

const props = defineProps<Props>()

const emit = defineEmits<{
  save: [input: { name: string }]
  retry: []
}>()
</script>
```

[UIAppNotesCard.vue](layers/ui/app/components/App/Notes/Card/UIAppNotesCard.vue) is the smallest real one: `note: UINote` and `to: string` in, a link out, and the date formatted in the component (`formatInstant`), not the page.

### Loading, Error, and Data States

Components handle their own state rendering — loading, error messages, and populated UI — all internally:

```vue
<template>
  <!-- Loading -->
  <p v-if="isLoading">
    Loading…
  </p>

  <!-- Error, with nothing to show -->
  <div v-else-if="error && !project" role="alert">
    <p>{{ error.message }}</p>
    <button type="button" @click="emit('retry')">
      Try again
    </button>
  </div>

  <!-- Data -->
  <div v-else-if="project">
    <!-- actual UI here -->
  </div>
</template>
```

`error.message` is rendered straight, never picked apart: every factory stores a `RequestFailure` whose message is already the server's own reason, and never blank (see the [nuxt-data-composables](../nuxt-data-composables/SKILL.md) skill). A failed refresh keeps the last good data, so a component that has data shows it with the failure beside it, as the note pages' "Couldn't refresh" line does. A component that tells refusals apart widens its own prop structurally, `(Error & { code?: ErrorCode }) | null` with `ErrorCode` from `~~/shared/api-error`, so the UI layer keeps its independence from `app/utils`. It branches on the code, never the status: `./stubapp check` fails a status comparison ([bin/lib/error-status-branch-guard.ts](bin/lib/error-status-branch-guard.ts)). The note page's "This note no longer exists" is that branch, read off `NOT_FOUND` by `useFetchNoteDetail`'s `isGone`.

A 422 names the fields it refused in `error.issues`. A form shows each sentence under its field with `fieldIssue(issues, 'title')` from [shared/api-error.ts](shared/api-error.ts), and the message alone only when no field was named.

### Mutation Pattern

Components never call mutation composables. They emit events; the page handles the side effect:

```vue
<!-- Component -->
<button type="submit" :disabled="isSaving">
  Save
</button>
```

```vue
<!-- Page wires it up -->
<UIAppProjectsForm :is-saving="isSaving" @save="handleSave" />
```

## How a component reaches behaviour

An `App/*` component never fetches and never imports `~/composables` (ADR-0004; ESLint refuses the import under `layers/ui/`, and [test/unit/ui-layer.test.ts](test/unit/ui-layer.test.ts) pins it). It gets what it shows and does in one of two sanctioned ways:

1. **Props in, emits out** — the default. The page wires a domain composable to the props and handles the emits.
2. **An injected port** — an `InjectionKey` the layer declares (in `layers/ui/app/composables/<port>.ts`) and an app plugin binds, for behaviour needed at a depth no page can wire. None exists yet; the first one is a decision to record.

## Component Taxonomy

All UI components live in the `layers/ui` Nuxt layer, under `App/`, named by their path with a `UIApp` prefix ([layers/ui/nuxt.config.ts](layers/ui/nuxt.config.ts)). There is no component library and no `Core/` of primitives: an app that wants one adds it.

```
layers/ui/app/components/
└── App/
    └── <Domain>/<Concept>/
        ├── UIApp<Domain><Concept>.vue
        └── UIApp<Domain><Concept>.test.ts
```

Components are auto-imported by that name (`<UIAppNotesCard>` in `app/pages/index.vue` has no import line). The test sits beside the component and runs in the `nuxt` vitest project: [UIAppNotesCard.test.ts](layers/ui/app/components/App/Notes/Card/UIAppNotesCard.test.ts) mounts the card on its props alone.

## When to Extract a Component

Extract when **any** of these are true:

| Signal | Example |
|--------|---------|
| Template section > ~50 lines | A card with multiple sub-sections |
| Reused in 2+ places | The note form, on the list page and the note page |
| Has its own loading/error states | An inline editable field |
| Independently testable behavior | A form with validation messages |
| Distinct conceptual responsibility | "Note card" vs "pager" vs "delete confirm" |

When **none** apply, keep it inline — premature extraction adds indirection without benefit.

## Specifying a Page

A page is nothing but wiring, so the only thing worth specifying about it is
whether the wiring holds: the composable it calls, the ref it passes down, the
value the component ends up rendering. A colocated component test can't reach
that — it hands the component its props directly, which is precisely the step
under suspicion. A Playwright spec can, but at a price that makes one per branch
unaffordable. The altitude in between is a **page spec** in `test/nuxt/`:
`mountSuspended` on the real page, `registerEndpoint` for the server, and
nothing between them mocked.

Write one when the defect lives *between* the layers — a page that discards the
error its composable stored and substitutes its own, a prop bound to the wrong
ref, a fetch that never fires because its key was empty. When it lives inside a
single component, its colocated test is cheaper and closer.

[test/nuxt/note-page.test.ts](test/nuxt/note-page.test.ts) is the worked example: the form starting from the read, a save refilling it from what the server kept, a 422 landing under its field, a 500 giving the generic failure, and `NOT_FOUND` showing "This note no longer exists", all through `app/pages/notes/[id].vue`. [test/nuxt/notes-page.test.ts](test/nuxt/notes-page.test.ts) does the same for the list page: paging, the empty state, a failed first read with Try again, and the new-note form. Their fixtures are in [test/nuxt/notes.ts](test/nuxt/notes.ts).

### The recipe

```ts
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'
import NotePage from '~/pages/notes/[id].vue'
import { rawNote } from './notes'
import { until } from './until'

// 1. The route, as the one mock — see the trap below.
const route = vi.hoisted(() => ({ params: { id: 'n1' } as Record<string, string> }))
mockNuxtImport('useRoute', () => () => route)

// 2. The server, at the URLs the composables actually build. `registerEndpoint`
//    is module-scope, so anything that varies per test goes through a `vi.fn()`
//    the test re-implements.
const read = vi.fn()
registerEndpoint('/api/notes/n1', { method: 'GET', handler: () => read() })

beforeEach(() => {
  // A read is cached by its key: each case reads its own.
  clearNuxtData()
  read.mockReset().mockImplementation(() => rawNote(1))
})

it('says the note is gone when the read answers NOT_FOUND', async () => {
  // 3. A failure is *thrown* with `createError`, never returned, so the
  //    composable stores the same `RequestFailure` it would store in the app.
  read.mockImplementation(() => {
    throw createError({ statusCode: 404, statusMessage: 'Note not found', data: { code: 'NOT_FOUND' } })
  })

  const page = await mountSuspended(NotePage)

  // 4. Wait for the state the case reads, never a fixed time.
  await until(() => expect(page.text()).toContain('This note no longer exists'))
})
```

Run it with `./stubapp test-fe` — `test/nuxt/` is the `nuxt` vitest project, so neither `./stubapp test-be` nor `./stubapp test-unit` reaches it. A spec path narrows it: `./stubapp test-fe test/nuxt/note-page.test.ts`.

### The trap: `mountSuspended`'s `route` option does not reach `useRoute()`

`mountSuspended(Page, { route: '/notes/n1' })` looks like it supplies the
params, and does not. `useRoute().params` inside a directly-mounted page comes
back empty, so a page that builds a URL from a param fetches
`/api/notes/undefined` instead.

This fails in the worst possible way: that URL has no registered endpoint, so
the page sits on its loading or error branch forever, and an assertion phrased
as an absence — "the banner never appears", "the request never fired" — **passes
for entirely the wrong reason**. Hence step 1 above, which is not optional. And
prove any new page spec red against the code it exists to catch before keeping
it.

## Checklist

When building a page + component pair:

- [ ] Page has no layout markup beyond one wrapper (`<NuxtLayout>` or one column `<div>`) — otherwise only component tags
- [ ] Page calls data composables (or one flow composable); component does not
- [ ] Component defines typed `Props` for all data, loading, and error state, in the UI layer's types
- [ ] Component defines typed `Emits` for all user actions
- [ ] Component handles loading/error/empty states internally
- [ ] Component lives under `layers/ui/app/components/App/<Domain>/<Concept>/`, with its test beside it
- [ ] Computed display logic (formatting, deriving) lives in the component, not the page
- [ ] Wiring no component test can reach — a page's error pass-through, a fetch that must fire — has a page spec in `test/nuxt/`
