# Composable Templates

Copy-paste templates for each composable type, read off the note's files in `app/composables/notes/`. Replace `Project` / `projects` with your domain. All factories (`useQuery`, `usePaginatedQuery`, `useMutation`) are top-level `app/composables/*.ts` and auto-imported, as are `apiFetch` and `apiParam`; everything in `app/composables/<domain>/` must be imported explicitly by consumers.

## keys.ts

```ts
// app/composables/projects/keys.ts
/** Query keys for the projects domain (ADR-0002). */
export const projectKey = (projectId: string) => `project-${projectId}`
/** A list's key names the list, not the page: every page shares it. */
export const projectListKey = 'project-list'
```

## types.ts

The UI type lives in the UI layer, which imports nothing from the server (ADR-0004):

```ts
// layers/ui/app/utils/types.ts
/** A project as the screens show it. */
export interface UIProject {
  id: string
  name: string
  /** ISO 8601, as the wire carries it. */
  createdAt: string
}
```

```ts
// app/composables/projects/types.ts
import type { UIProject } from '~~/layers/ui/app/utils/types'
import type { ProjectResponse } from '~~/server/types/projects/project'

// The bodies the writes send, as the routes' schemas take them.
export type { CreateProjectInput } from '~~/server/types/projects/create'
export type { UpdateProjectInput } from '~~/server/types/projects/update'

// The one place the wire becomes what the screens show. It takes the wire as
// declared: no String() on an instant (ADR-0012).
export function toProject(raw: ProjectResponse): UIProject {
  return {
    id: raw.id,
    name: raw.name,
    createdAt: raw.createdAt,
  }
}
```

## useFetchProjectDetail.ts

```ts
import type { MaybeRefOrGetter } from 'vue'
import { projectKey } from './keys'
import { toProject } from './types'

export function useFetchProjectDetail(id: MaybeRefOrGetter<string>) {
  return useQuery({
    url: () => `/api/projects/${apiParam(toValue(id))}`,
    key: () => projectKey(toValue(id)),
    transform: toProject,
    label: 'useFetchProjectDetail',
  })
}
```

For an id that is never empty: a route's own `[id]`. An id that resolves late needs a gated factory first — see [SKILL.md](SKILL.md#detail-read--usequery). A read that branches on a refusal adds the branch here, on the code, as `useFetchNoteDetail`'s `isGone` does.

## useFetchProjectList.ts

```ts
import { projectListKey } from './keys'
import { toProject } from './types'

export function useFetchProjectList() {
  return usePaginatedQuery({
    url: '/api/projects',
    key: projectListKey,
    transform: toProject, // one item, not the page
    label: 'useFetchProjectList',
  })
}
```

No generic: the route types the rows from the url — see [SKILL.md](SKILL.md#e2e-type-safety--no-explicit-generics). A filter in the query goes into the key too, or two filtered views collide on one cache entry.

## useCreateProject.ts

`invalidate` names exactly the keyed queries this write dirties (ADR-0002), lists included:

```ts
import type { CreateProjectInput } from './types'
import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { projectListKey } from './keys'
import { toProject } from './types'

export function useCreateProject(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (input: CreateProjectInput) =>
      apiFetch('/api/projects', { method: 'POST', body: input }).then(toProject),
    { invalidate: projectListKey, label: 'useCreateProject', ...surface },
  )
}
```

A write that dirties another domain's read imports that domain's `keys.ts`: the import documents the coupling.

## useUpdateProject.ts

```ts
import type { UpdateProjectInput } from './types'
import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { projectKey, projectListKey } from './keys'
import { toProject } from './types'

export function useUpdateProject(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (id: string, input: UpdateProjectInput) =>
      apiFetch(`/api/projects/${apiParam(id)}`, { method: 'PATCH', body: input }).then(toProject),
    // The keys come from the call's own arguments, resolved once it has landed.
    { invalidate: ([id]) => [projectKey(id), projectListKey], label: 'useUpdateProject', ...surface },
  )
}
```

## useDeleteProject.ts

```ts
import type { MutationSurfaceOptions } from '~/composables/useMutation'
import { projectListKey } from './keys'

export function useDeleteProject(surface: MutationSurfaceOptions = {}) {
  return useMutation(
    (id: string) =>
      apiFetch(`/api/projects/${apiParam(id)}`, { method: 'DELETE' }).then(gone => gone.id),
    // Not the project's own read: it would refetch what was just deleted. The
    // caller leaves that page.
    { invalidate: projectListKey, label: 'useDeleteProject', ...surface },
  )
}
```

## Usage in a page

A page calls the composables and binds what they return; anything beyond wiring goes into a flow composable (`useNoteEditor` is the note page's) or a component:

```vue
<script setup lang="ts">
// Domain composables are NOT auto-imported — explicit imports required.
import { useFetchProjectDetail } from '~/composables/projects/useFetchProjectDetail'
import { useUpdateProject } from '~/composables/projects/useUpdateProject'

const route = useRoute()
const id = computed(() => route.params.id as string)

const { data: project, isLoading, isError, error, refresh } = useFetchProjectDetail(id)
const { execute: updateProject, isLoading: isSaving, error: saveError } = useUpdateProject()

async function handleSave(input: { name: string }) {
  // The mutation already invalidated projectKey(id); never refresh by hand.
  await updateProject(id.value, input)
}
</script>

<template>
  <UIAppProjectsDetail
    :project="project"
    :is-loading="isLoading"
    :is-error="isError"
    :error="error"
    :is-saving="isSaving"
    :save-error="saveError"
    @save="handleSave"
    @retry="refresh()"
  />
</template>
```
