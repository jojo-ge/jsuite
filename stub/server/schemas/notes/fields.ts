import { z } from 'zod'
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from '../../../shared/note'

/** A title: trimmed, never empty, at most {@link NOTE_TITLE_MAX} characters. */
export const noteTitleField = z.string().trim().min(1, 'Give the note a title').max(NOTE_TITLE_MAX, `A title is at most ${NOTE_TITLE_MAX} characters`)

/** A body: any text, empty included, at most {@link NOTE_BODY_MAX} characters. */
export const noteBodyField = z.string().max(NOTE_BODY_MAX, `A body is at most ${NOTE_BODY_MAX} characters`)
