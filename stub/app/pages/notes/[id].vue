<script setup lang="ts">
import { fieldIssue } from '~~/shared/api-error'
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from '~~/shared/note'
import { useNoteEditor } from '~/composables/notes/useNoteEditor'

// One note: read it, edit it in a form, delete it. The flow is
// `useNoteEditor`'s; the page says where a delete lands.
const route = useRoute()
// A `[id]` segment is one string. vue-router hands it back decoded, so it
// reaches the API through `apiParam` (in `useFetchNoteDetail`), never raw.
const id = computed(() => route.params.id as string)

const {
  note,
  isLoading,
  isError,
  isGone,
  error,
  refresh,
  title,
  body,
  save,
  saved,
  isSaving,
  saveError,
  confirming,
  confirmDelete,
  isDeleting,
  deleteError,
} = useNoteEditor(id, { onDeleted: () => navigateTo('/') })

useHead({ title: () => note.value?.title ?? 'Note' })
</script>

<template>
  <div class="space-y-6">
    <NuxtLink
      to="/"
      class="text-sm text-blue-700 hover:underline"
    >
      ← All notes
    </NuxtLink>

    <p
      v-if="isLoading"
      class="text-sm text-gray-600"
    >
      Loading the note…
    </p>

    <div
      v-else-if="isGone"
      class="rounded-lg border border-gray-200 bg-white p-6"
      role="status"
    >
      <h1 class="text-lg font-semibold">
        This note no longer exists
      </h1>
      <p class="mt-1 text-sm text-gray-600">
        It was deleted, or the link was never right.
      </p>
      <NuxtLink
        to="/"
        class="mt-3 inline-block text-sm text-blue-700 hover:underline"
      >
        Back to the notes
      </NuxtLink>
    </div>

    <div
      v-else-if="isError && !note"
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

    <template v-else-if="note">
      <p
        v-if="isError"
        class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        role="status"
      >
        Couldn't refresh this note: {{ error?.message }}
        <button
          type="button"
          class="ml-1 underline"
          @click="refresh()"
        >
          Try again
        </button>
      </p>
      <form
        class="space-y-3 rounded-lg border border-gray-200 bg-white p-4 shadow-sm"
        novalidate
        aria-label="Edit note"
        @submit.prevent="save"
      >
        <h1 class="text-2xl font-semibold tracking-tight">
          {{ note.title }}
        </h1>
        <div>
          <label
            for="note-title"
            class="block text-sm font-medium text-gray-700"
          >Title</label>
          <input
            id="note-title"
            v-model="title"
            type="text"
            :maxlength="NOTE_TITLE_MAX"
            class="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
          >
          <p
            v-if="fieldIssue(saveError?.issues, 'title')"
            class="mt-1 text-sm text-red-700"
          >
            {{ fieldIssue(saveError?.issues, 'title') }}
          </p>
        </div>
        <div>
          <label
            for="note-body"
            class="block text-sm font-medium text-gray-700"
          >Body</label>
          <textarea
            id="note-body"
            v-model="body"
            rows="8"
            :maxlength="NOTE_BODY_MAX"
            class="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
          />
          <p
            v-if="fieldIssue(saveError?.issues, 'body')"
            class="mt-1 text-sm text-red-700"
          >
            {{ fieldIssue(saveError?.issues, 'body') }}
          </p>
        </div>
        <p
          v-if="saveError && !saveError.issues.length"
          class="text-sm text-red-700"
          role="alert"
        >
          {{ saveError.message }}
        </p>
        <div class="flex items-center gap-3">
          <button
            type="submit"
            :disabled="isSaving"
            class="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Save
          </button>
          <span
            v-if="saved"
            class="text-sm text-green-700"
            role="status"
          >Saved</span>
        </div>
      </form>

      <div class="rounded-lg border border-gray-200 bg-white p-4">
        <button
          v-if="!confirming"
          type="button"
          class="text-sm font-medium text-red-700 hover:underline"
          @click="confirming = true"
        >
          Delete note
        </button>
        <div
          v-else
          class="flex items-center gap-3 text-sm"
        >
          <span>Delete this note for good?</span>
          <button
            type="button"
            :disabled="isDeleting"
            class="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700 disabled:opacity-50"
            @click="confirmDelete"
          >
            Yes, delete it
          </button>
          <button
            type="button"
            class="text-gray-700 hover:underline"
            @click="confirming = false"
          >
            Keep it
          </button>
        </div>
        <p
          v-if="deleteError"
          class="mt-2 text-sm text-red-700"
          role="alert"
        >
          {{ deleteError.message }}
        </p>
      </div>
    </template>
  </div>
</template>
