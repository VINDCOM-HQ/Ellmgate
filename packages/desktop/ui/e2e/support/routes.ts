import { fromBase64Url, toBase64Url } from "@ellmgate-ai/util/base64url"

const SESSION_SEGMENT = "session"

function pathSegments(url: string): readonly string[] {
  const pathname = url.startsWith("/") ? url.split(/[?#]/)[0] : new URL(url).pathname
  return pathname.split("/").filter((segment) => segment.length > 0)
}

function escapeForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function workspaceSlug(directory: string): string {
  return toBase64Url(directory)
}

export function directoryFromSlug(slug: string): string {
  return fromBase64Url(slug)
}

export function workspaceRoute(directory: string): string {
  return `/${workspaceSlug(directory)}`
}

export function sessionRoute(directory: string, sessionId?: string): string {
  const parts = [workspaceRoute(directory), SESSION_SEGMENT, ...(sessionId ? [sessionId] : [])]
  return parts.join("/")
}

export function sessionIdFromUrl(url: string): string | undefined {
  const segments = pathSegments(url)
  const marker = segments.indexOf(SESSION_SEGMENT)
  if (marker < 0) return undefined
  return segments[marker + 1]
}

export function projectSlugFromUrl(url: string): string | undefined {
  const segments = pathSegments(url)
  const marker = segments.indexOf(SESSION_SEGMENT)
  if (marker < 1) return undefined
  return segments[marker - 1]
}

export function sessionUrlPattern(slug: string, sessionId?: string): RegExp {
  const tail = sessionId ? `/${escapeForPattern(sessionId)}(?:[/?#]|$)` : ""
  return new RegExp(`/${escapeForPattern(slug)}/${SESSION_SEGMENT}${tail}`)
}
