import type { ValidationIssue } from '../../shared/api-error'
import { createError } from 'h3'
import { ErrorCode } from '../../shared/api-error'

export { ErrorCode }
export type { ValidationIssue }

export function notFound(resource: string): never {
  throw createError({
    statusCode: 404,
    statusMessage: `${resource} not found`,
    data: { code: ErrorCode.NOT_FOUND },
  })
}

export function badRequest(message: string): never {
  throw createError({
    statusCode: 400,
    statusMessage: message,
    data: { code: ErrorCode.BAD_REQUEST },
  })
}

/**
 * The request was well formed JSON but its content was refused — the same 422
 * shape `defineApiHandler` answers for a schema failure, for the checks a
 * schema cannot make (a key that names nothing, a rule across rows). A client
 * reads one shape whichever layer refused.
 */
export function validationFailed(issues: ValidationIssue[]): never {
  throw createError({
    statusCode: 422,
    statusMessage: 'Validation Error',
    data: { code: ErrorCode.VALIDATION_ERROR, issues },
  })
}
