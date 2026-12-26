import type { NoteResponse } from '~~/server/types/notes/note'
import type { PaginatedResponse } from '~~/server/types/pagination'
import { createError } from 'h3'
import { ErrorCode } from '~~/shared/api-error'

// What the note page specs answer from their `registerEndpoint` handlers: notes
// and pages shaped as the API sends them, and its refusals.

/** The `n`th note as the API sends it; a higher `n` changed later. */
export function rawNote(n: number, overrides: Partial<NoteResponse> = {}): NoteResponse {
  const at = new Date(Date.UTC(2026, 11, 22, 9, n)).toISOString()
  return { id: `n${n}`, title: `Note ${n}`, body: `Body ${n}`, createdAt: at, updatedAt: at, ...overrides }
}

/** One page of `notes` as `GET /api/notes?page=&limit=` answers it. */
export function notesPage(notes: NoteResponse[], page: number, limit: number): PaginatedResponse<NoteResponse> {
  const totalPages = Math.ceil(notes.length / limit)
  return {
    data: notes.slice((page - 1) * limit, page * limit),
    meta: { page, limit, total: notes.length, totalPages, hasNext: page < totalPages, hasPrev: page > 1 },
  }
}

/** A refusal as the server's error helpers throw it (`server/utils/errors.ts`). */
export function refusal(statusCode: number, code: ErrorCode, statusMessage: string, extra: Record<string, unknown> = {}) {
  return createError({ statusCode, statusMessage, data: { code, ...extra } })
}

/** A 422 naming one field, as `defineApiHandler` answers a schema failure. */
export function fieldRefusal(path: string, message: string) {
  return refusal(422, ErrorCode.VALIDATION_ERROR, 'Validation Error', { issues: [{ path, message }] })
}
