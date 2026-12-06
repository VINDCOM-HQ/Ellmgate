export interface ApiErrorOptions extends ErrorOptions {
  readonly details?: Readonly<Record<string, unknown>>
  readonly retryAfterSeconds?: number
}

export class ApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly details?: Readonly<Record<string, unknown>>
  readonly retryAfterSeconds?: number

  constructor(status: number, message: string, code?: string, options?: ApiErrorOptions) {
    super(message, options)
    this.status = status
    this.code = code
    this.details = options?.details
    this.retryAfterSeconds = options?.retryAfterSeconds
    this.name = "ApiError"
  }
}

export const INVALID_REQUEST_MESSAGE = "The request is not valid"
const ISSUE_MESSAGE_LIMIT = 200
const ISSUE_LIMIT = 20

export interface InvalidRequestIssue {
  readonly path: string
  readonly message: string
}

export function invalidRequest(issues: readonly InvalidRequestIssue[]): ApiError {
  return new ApiError(400, INVALID_REQUEST_MESSAGE, "invalid_request", {
    details: {
      issues: issues.slice(0, ISSUE_LIMIT).map((issue) => ({
        path: issue.path,
        message: issue.message.slice(0, ISSUE_MESSAGE_LIMIT),
      })),
    },
  })
}

export function validationError(path: string, message: string): ApiError {
  return invalidRequest([{ path, message }])
}

export interface IssueSource {
  readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[]
}

export function issuesOf(source: IssueSource): InvalidRequestIssue[] {
  return source.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message }))
}

export function issuesValidationError(source: IssueSource): ApiError {
  return invalidRequest(issuesOf(source))
}
