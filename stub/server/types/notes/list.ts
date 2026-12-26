import type { PaginatedResponse } from '../pagination'
import type { NoteResponse } from './note'

/** `GET /api/notes`: a page of notes, newest first. */
export type ListNotesResponse = PaginatedResponse<NoteResponse>
