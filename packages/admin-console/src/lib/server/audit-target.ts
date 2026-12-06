const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NUMERIC_PATTERN = /^\d+$/
const OPAQUE_ID_PATTERN = /^(?=.*\d)[A-Za-z0-9_-]{20,}$/
const PREFIX_SEGMENTS = new Set(["api"])
const VERSION_PATTERN = /^v\d+$/
const MAX_RESOURCE_LENGTH = 128

export interface AuditTarget {
  readonly resource: string
  readonly resourceId: string | undefined
}

export function isUuid(value: string | undefined): value is string {
  return value !== undefined && UUID_PATTERN.test(value)
}

function isParamTemplate(segment: string): boolean {
  return segment.startsWith("[") && segment.endsWith("]")
}

function isGroupTemplate(segment: string): boolean {
  return segment.startsWith("(") && segment.endsWith(")")
}

function looksLikeId(segment: string): boolean {
  return UUID_PATTERN.test(segment) || NUMERIC_PATTERN.test(segment) || OPAQUE_ID_PATTERN.test(segment)
}

function stripPrefix(segments: readonly string[]): readonly string[] {
  const withoutApi = segments[0] !== undefined && PREFIX_SEGMENTS.has(segments[0]) ? segments.slice(1) : segments
  return withoutApi[0] !== undefined && VERSION_PATTERN.test(withoutApi[0]) ? withoutApi.slice(1) : withoutApi
}

function joinResource(segments: readonly string[]): string {
  const joined = segments.join(".")
  return (joined.length > 0 ? joined : "root").slice(0, MAX_RESOURCE_LENGTH)
}

function lastUuid(values: readonly string[]): string | undefined {
  return [...values].reverse().find((value) => UUID_PATTERN.test(value))
}

function fromTemplate(pathSegments: readonly string[], routeId: string): AuditTarget | null {
  const templateSegments = routeId.split("/").filter((segment) => segment.length > 0 && !isGroupTemplate(segment))
  if (templateSegments.length !== pathSegments.length) return null
  const pairs = templateSegments.map((template, index) => ({ template, value: pathSegments[index] ?? "" }))
  const stripped = stripPrefix(pairs.map((pair) => pair.template))
  const offset = pairs.length - stripped.length
  const relevant = pairs.slice(offset)
  const staticSegments = relevant.filter((pair) => !isParamTemplate(pair.template)).map((pair) => pair.template)
  const paramValues = relevant.filter((pair) => isParamTemplate(pair.template)).map((pair) => pair.value)
  return { resource: joinResource(staticSegments), resourceId: lastUuid(paramValues) }
}

export function deriveAuditTarget(pathname: string, routeId?: string | null): AuditTarget {
  const pathSegments = pathname.split("/").filter((segment) => segment.length > 0)
  const templated = routeId ? fromTemplate(pathSegments, routeId) : null
  if (templated) return templated
  const relevant = stripPrefix(pathSegments)
  const staticSegments = relevant.filter((segment) => !looksLikeId(segment))
  return { resource: joinResource(staticSegments), resourceId: lastUuid(relevant) }
}
