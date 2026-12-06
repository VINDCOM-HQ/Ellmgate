import { ApiError } from "#lib/server/api-utils.ts"
import { validationError } from "@vindcom/platform-core/http/api-error"

export type EntityTag = { readonly weak: boolean; readonly opaque: string }

export type IfMatch = { readonly kind: "any" } | { readonly kind: "tags"; readonly tags: readonly EntityTag[] }

const ENTITY_TAG_LIST_ITEM = /[ \t]*(W\/)?("[\x21\x23-\x7e]*")[ \t]*(?:,|$)/y
const ENTITY_TAG = /^(W\/)?("[\x21\x23-\x7e]*")$/
const MAX_PRECONDITION_LENGTH = 1024
const PRECONDITION_REQUIRED_MESSAGE = "This change must name the version it replaces in If-Match"
const PRECONDITION_FAILED_MESSAGE = "The resource changed since it was read"
const INVALID_IF_MATCH_MESSAGE = "If-Match must be * or a list of entity tags"

function invalidIfMatch(): ApiError {
  return validationError("If-Match", INVALID_IF_MATCH_MESSAGE)
}

function parseEntityTags(header: string, from = 0, parsed: readonly EntityTag[] = []): readonly EntityTag[] | null {
  if (from >= header.length) return parsed
  const matcher = new RegExp(ENTITY_TAG_LIST_ITEM.source, "y")
  matcher.lastIndex = from
  const match = matcher.exec(header)
  if (!match?.[2] || matcher.lastIndex === from) return null
  return parseEntityTags(header, matcher.lastIndex, [...parsed, { weak: match[1] !== undefined, opaque: match[2] }])
}

export function parseEntityTag(value: string): EntityTag | null {
  const match = ENTITY_TAG.exec(value.trim())
  return match?.[2] ? { weak: match[1] !== undefined, opaque: match[2] } : null
}

export function requireIfMatch(request: Request): IfMatch {
  const header = request.headers.get("if-match")?.trim() ?? ""
  if (header === "") throw new ApiError(428, PRECONDITION_REQUIRED_MESSAGE, "precondition_required")
  if (header.length > MAX_PRECONDITION_LENGTH) throw invalidIfMatch()
  if (header === "*") return { kind: "any" }
  const tags = parseEntityTags(header)
  if (tags === null) throw invalidIfMatch()
  return { kind: "tags", tags }
}

export function assertIfMatch(precondition: IfMatch, currentTag: string): void {
  if (precondition.kind === "any") return
  const matches = precondition.tags.some((tag) => !tag.weak && tag.opaque === currentTag)
  if (!matches) throw new ApiError(412, PRECONDITION_FAILED_MESSAGE, "precondition_failed")
}

export function ifNoneMatchHolds(request: Request, currentTag: string): boolean {
  const header = request.headers.get("if-none-match")?.trim() ?? ""
  if (header === "" || header.length > MAX_PRECONDITION_LENGTH) return false
  if (header === "*") return true
  const current = parseEntityTag(currentTag)
  const tags = parseEntityTags(header)
  if (current === null || tags === null) return false
  return tags.some((tag) => tag.opaque === current.opaque)
}
