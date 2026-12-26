<script setup lang="ts">
import { fieldIssue } from '~~/shared/api-error'
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from '~~/shared/note'
import { useCreateNote } from '~/composables/notes/useCreateNote'
import { useFetchNoteList } from '~/composables/notes/useFetchNoteList'

// The app's address: the notes, a page at a time, and a form that makes one.
useHead({ title: 'Notes' })

const {
  items: notes,
  page,
  total,
  totalPages,
  hasNext,
  hasPrev,
  isLoading,
  isFetching,
  isError,
  isEmpty,
  error,
  next,
  prev,
  goTo,
  refresh,
} = useFetchNoteList()

const title = ref('')
const body = ref('')
const { execute: createNote, isLoading: isCreating, error: createError } = useCreateNote()

async function handleCreate() {
  const made = await createNote({ title: title.value, body: body.value })
  if (made) {
    title.value = ''
    body.value = ''
    // The new note is the newest, so it is on the first page.
    goTo(1)
  }
}
</script>

<template>
  <div class="space-y-8">
    <header>
      <h1 class="text-2xl font-semibold tracking-tight">
        Notes
      </h1>
      <p class="mt-1 text-sm text-gray-600">
        The example resource. Replace it with the app's own.
      </p>
    </header>

    <form
      class="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
      novalidate
      aria-label="New note"
      @submit.prevent="handleCreate"
    >
      <h2 class="font-medium">
        New note
      </h2>
      <div>
        <label
          for="new-note-title"
          class="block text-sm font-medium text-gray-700"
        >Title</label>
        <input
          id="new-note-title"
          v-model="title"
          type="text"
          :maxlength="NOTE_TITLE_MAX"
          class="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
        >
        <p
          v-if="fieldIssue(createError?.issues, 'title')"
          class="mt-1 text-sm text-red-700"
        >
          {{ fieldIssue(createError?.issues, 'title') }}
        </p>
      </div>
      <div>
        <label
          for="new-note-body"
          class="block text-sm font-medium text-gray-700"
        >Body</label>
        <textarea
          id="new-note-body"
          v-model="body"
          rows="3"
          :maxlength="NOTE_BODY_MAX"
          class="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
        />
        <p
          v-if="fieldIssue(createError?.issues, 'body')"
          class="mt-1 text-sm text-red-700"
        >
          {{ fieldIssue(createError?.issues, 'body') }}
        </p>
      </div>
      <p
        v-if="createError && !createError.issues.length"
        class="text-sm text-red-700"
        role="alert"
      >
        {{ createError.message }}
      </p>
      <button
        type="submit"
        :disabled="isCreating"
        class="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
      >
        Add note
      </button>
    </form>

    <section aria-label="All notes">
      <p
        v-if="isLoading"
        class="text-sm text-gray-600"
      >
        Loading notes…
      </p>
      <div
        v-else-if="isError && !notes.length"
        class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        role="alert"
      >
        <p>{{ error?.message }}</p>
        <button
          type="button"
          class="mt-2 underline"
          @click="refresh()"
        >
          Try again
        </button>
      </div>
      <p
        v-else-if="isEmpty"
        class="text-sm text-gray-600"
      >
        No notes yet. Add the first one above.
      </p>
      <template v-else>
        <p
          v-if="isError"
          class="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          role="status"
        >
          Couldn't refresh the notes: {{ error?.message }}
          <button
            type="button"
            class="ml-1 underline"
            @click="refresh()"
          >
            Try again
          </button>
        </p>
        <ul class="space-y-3">
          <li
            v-for="note in notes"
            :key="note.id"
          >
            <UIAppNotesCard
              :note="note"
              :to="`/notes/${encodeURIComponent(note.id)}`"
            />
          </li>
        </ul>
        <nav
          v-if="totalPages > 1"
          class="mt-6 flex items-center justify-between text-sm"
          aria-label="Pages"
        >
          <button
            type="button"
            :disabled="!hasPrev || isFetching"
            class="rounded-md border border-gray-300 bg-white px-3 py-1.5 disabled:opacity-50"
            @click="prev()"
          >
            Newer
          </button>
          <span class="text-gray-600">Page {{ page }} of {{ totalPages }} · {{ total }} notes</span>
          <button
            type="button"
            :disabled="!hasNext || isFetching"
            class="rounded-md border border-gray-300 bg-white px-3 py-1.5 disabled:opacity-50"
            @click="next()"
          >
            Older
          </button>
        </nav>
      </template>
    </section>
  </div>
</template>
