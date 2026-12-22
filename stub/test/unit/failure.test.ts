// What a surface reads off a failed request: the server's words and its code.
import { describe, expect, it } from 'vitest'
import { GENERIC_FAILURE, RequestFailure } from '../../app/utils/failure'

/** A refusal as ofetch throws it: Nitro's body under `data`, the helper's own `data` inside. */
function refusal(statusCode: number, statusMessage: string, data?: Record<string, unknown>) {
  return { statusCode, statusMessage, data: { statusCode, statusMessage, data } }
}

describe('a failed request, read', () => {
  it('carries a route\'s refusal code and its words', () => {
    const failure = new RequestFailure(refusal(404, 'Note not found', { code: 'NOT_FOUND' }))
    expect(failure.code).toBe('NOT_FOUND')
    expect(failure.message).toBe('Note not found')
  })

  it('reads no code off a bare 404 from in front of the routes: the status is not the code', () => {
    const failure = new RequestFailure(refusal(404, 'Not Found'))
    expect(failure.statusCode).toBe(404)
    expect(failure.code).toBeUndefined()
  })

  it('reads no code it does not know', () => {
    expect(new RequestFailure(refusal(409, 'Conflict', { code: 'SOMETHING_NEW' })).code).toBeUndefined()
  })

  it('takes a 422\'s first issue as its reason and keeps every issue', () => {
    const issues = [{ path: 'title', message: 'Give the note a title' }]
    const failure = new RequestFailure(refusal(422, 'Validation Error', { code: 'VALIDATION_ERROR', issues }))
    expect(failure.message).toBe('Give the note a title')
    expect(failure.issues).toEqual(issues)
  })

  it('says the one generic sentence for a 5xx or a dropped connection, never the trace', () => {
    expect(new RequestFailure(refusal(500, 'Internal Server Error')).message).toBe(GENERIC_FAILURE)
    expect(new RequestFailure(new TypeError('Failed to fetch')).message).toBe(GENERIC_FAILURE)
  })
})
