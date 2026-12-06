import { fileNameOf } from "@ellmgate-ai/util/file-path"

const DRIVE = /^[A-Za-z]:$/
const DRIVE_ROOT = /^[A-Za-z]:\/$/
const DRIVE_PREFIX = /^[A-Za-z]:\//

export function sanitizeQuery(value: string | undefined) {
  const firstLine = (value ?? "").split(/\r?\n/, 1)[0] ?? ""
  return Array.from(firstLine)
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code > 0x1f && code !== 0x7f
    })
    .join("")
    .trim()
}

export function toForwardSlashes(input: string) {
  const unified = input.replaceAll("\\", "/")
  const unc = unified.startsWith("//") && !unified.startsWith("///")
  const collapsed = unified.replace(/\/{2,}/g, "/")
  return unc ? `/${collapsed}` : collapsed
}

export function withDriveRoot(input: string) {
  const unified = toForwardSlashes(input)
  return DRIVE.test(unified) ? `${unified}/` : unified
}

const isBareRoot = (value: string) => value === "/" || value === "//" || DRIVE_ROOT.test(value)

export function stripTrailingSlash(input: string) {
  const value = withDriveRoot(input)
  return isBareRoot(value) ? value : value.replace(/\/+$/, "")
}

export function joinPath(base: string | undefined, relative: string) {
  const head = stripTrailingSlash(base ?? "")
  const tail = stripTrailingSlash(relative).replace(/^\/+/, "")
  if (!head || !tail) return head || tail
  return head.endsWith("/") ? head + tail : `${head}/${tail}`
}

export function rootOf(input: string) {
  const value = withDriveRoot(input)
  if (value.startsWith("//")) return "//"
  if (value.startsWith("/")) return "/"
  return DRIVE_PREFIX.test(value) ? value.slice(0, 3) : ""
}

export function parentOf(input: string) {
  const value = stripTrailingSlash(input)
  if (isBareRoot(value)) return value
  const cut = value.lastIndexOf("/")
  if (cut <= 0) return "/"
  if (cut === 2 && /^[A-Za-z]:/.test(value)) return value.slice(0, 3)
  return value.slice(0, cut)
}

export type QueryMode = "relative" | "tilde" | "absolute"

export function queryMode(input: string): QueryMode {
  const value = withDriveRoot(input.trim())
  if (value.startsWith("~")) return "tilde"
  return value && rootOf(value) ? "absolute" : "relative"
}

export function homeRelative(absolute: string, home: string | undefined) {
  if (!home) return ""
  const full = stripTrailingSlash(absolute)
  const base = stripTrailingSlash(home)
  const fullLower = full.toLowerCase()
  const baseLower = base.toLowerCase()
  if (fullLower === baseLower) return "~"
  return fullLower.startsWith(`${baseLower}/`) ? `~${full.slice(base.length)}` : ""
}

export function displayPath(absolute: string, query: string, home: string | undefined) {
  const full = stripTrailingSlash(absolute)
  if (queryMode(query) === "absolute") return full
  return homeRelative(full, home) || full
}

const trailingSlash = (value: string) => (!value || value.endsWith("/") ? value : `${value}/`)

export function searchText(absolute: string, home: string | undefined) {
  const full = stripTrailingSlash(absolute)
  const tilde = homeRelative(full, home)
  const variants = [full, trailingSlash(full), tilde, trailingSlash(tilde), fileNameOf(full)].filter(Boolean)
  return [...new Set(variants)].join("\n")
}

export type Scope = { directory: string; path: string }

export function scopeQuery(value: string, start: string | undefined, home: string | undefined): Scope | undefined {
  if (!start) return undefined
  const raw = withDriveRoot(value)
  const homeBase = stripTrailingSlash(home ?? start)
  if (!raw) return { directory: stripTrailingSlash(start), path: "" }
  if (raw === "~") return { directory: homeBase, path: "" }
  if (raw.startsWith("~/")) return { directory: homeBase, path: raw.slice(2) }
  const root = rootOf(raw)
  if (root) return { directory: stripTrailingSlash(root), path: raw.slice(root.length) }
  return { directory: stripTrailingSlash(start), path: raw }
}

export function looksLikePath(value: string) {
  const raw = withDriveRoot(value)
  return raw.startsWith("~") || Boolean(rootOf(raw)) || raw.includes("/")
}
