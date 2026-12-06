import type { IncomingMessage } from "node:http"

export const MACHINE_API_CONTENT_TYPE = "application/octet-stream"

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])
const MACHINE_API_PREFIX = "/api/"
const PATH_BASE = "http://internal.invalid"
const SESSION_COOKIE_NAMES: readonly string[] = ["__Host-session", "__session"]

function isOriginFormTarget(url: string | undefined): url is string {
  return url !== undefined && url.startsWith("/") && !url.startsWith("//")
}

function requestPath(url: string | undefined): string | null {
  if (!isOriginFormTarget(url)) return null
  const target = `${PATH_BASE}${url}`
  return URL.canParse(target) ? new URL(target).pathname : null
}

function isBodyless(request: IncomingMessage): boolean {
  const length = request.headers["content-length"]
  return request.headers["transfer-encoding"] === undefined && (length === undefined || length === "0")
}

function carriesMachineCredential(request: IncomingMessage): boolean {
  return request.headers.authorization !== undefined
}

function carriesSessionCookie(request: IncomingMessage): boolean {
  const header = request.headers.cookie ?? ""
  return SESSION_COOKIE_NAMES.some((name) => header.split(";").some((part) => part.trim().startsWith(`${name}=`)))
}

export function labelBodylessMachineApiRequest(request: IncomingMessage): void {
  if (!MUTATING_METHODS.has((request.method ?? "").toUpperCase())) return
  if (request.headers.origin !== undefined || request.headers["content-type"] !== undefined) return
  if (!isBodyless(request)) return
  if (!carriesMachineCredential(request) || carriesSessionCookie(request)) return
  if (!requestPath(request.url)?.startsWith(MACHINE_API_PREFIX)) return
  request.headers["content-type"] = MACHINE_API_CONTENT_TYPE
}
