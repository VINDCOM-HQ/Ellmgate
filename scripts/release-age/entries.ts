export type EntryKind = "npm" | "crate" | "action" | "image" | "tool" | "provider" | "unverified"

export type Entry = {
  kind: EntryKind
  name: string
  version: string
  hint?: string
  file: string
}

export type Parser = (file: string, text: string) => Entry[]

const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const LOCAL_SOURCE = /^(?:workspace|link|file|portal):/
const NPM_TARBALL =
  /^https:\/\/registry\.npmjs\.org\/(?:@[^/]+\/)?[^/]+\/-\/[^/]+-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.tgz$/
const BUN_PACKAGE = /^\s+"[^"]+": \["((?:@[^@"/]+\/)?[^@"]+)@([^"]+)"(?:, "([^"]*)")?/
const CARGO_PACKAGE = /\[\[package\]\]\s*\nname = "([^"]+)"\s*\nversion = "([^"]+)"(?:\s*\nsource = "([^"]+)")?/g
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index"
const ACTION_USE =
  /uses:\s*["']?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:\/[^@\s"']*)?@([0-9a-f]{40})["']?(?:[ \t]*#[ \t]*(\S+))?/g
const IMAGE_REF =
  /(?:(?<=docker:\/\/)|(?<![\w./-]))((?:[a-z0-9][a-z0-9.-]*(?::\d+)?\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*)(?::([\w][\w.-]{0,127}))?@(sha256:[a-f0-9]{64})/g
const PROVIDER_BLOCK = /provider "([^"]+)" \{\s*\n\s*version\s*=\s*"([^"]+)"/g

export function parseBunLock(file: string, text: string): Entry[] {
  const entries: Entry[] = []
  for (const line of text.split("\n")) {
    const match = BUN_PACKAGE.exec(line)
    if (!match) continue
    const [, name, source, registry] = match
    if (!name || !source || LOCAL_SOURCE.test(source)) continue
    const tarball = NPM_TARBALL.exec(source)
    if (SEMVER.test(source) && !registry) entries.push({ kind: "npm", name, version: source, file })
    else if (tarball?.[1]) entries.push({ kind: "npm", name, version: tarball[1], file })
    else entries.push({ kind: "unverified", name, version: registry ? `${source} from ${registry}` : source, file })
  }
  return entries
}

export function parsePackageLock(file: string, text: string): Entry[] {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed) || !isRecord(parsed.packages)) return []
  const entries: Entry[] = []
  for (const [path, value] of Object.entries(parsed.packages)) {
    if (!path || !isRecord(value) || value.link === true) continue
    const version = value.version
    const resolved = value.resolved
    if (typeof version !== "string" || typeof resolved !== "string" || LOCAL_SOURCE.test(resolved)) continue
    const name = typeof value.name === "string" ? value.name : path.slice(path.lastIndexOf("node_modules/") + 13)
    const fromRegistry = resolved.startsWith("https://registry.npmjs.org/") && SEMVER.test(version)
    entries.push(
      fromRegistry ? { kind: "npm", name, version, file } : { kind: "unverified", name, version: resolved, file },
    )
  }
  return entries
}

export function parseCargoLock(file: string, text: string): Entry[] {
  const normalised = text.replace(/\r\n/g, "\n")
  return [...normalised.matchAll(CARGO_PACKAGE)].flatMap(([, name, version, source]): Entry[] => {
    if (!name || !version || !source) return []
    if (source === CRATES_IO) return [{ kind: "crate", name, version, file }]
    return [{ kind: "unverified", name, version: `${version} from ${source}`, file }]
  })
}

export function parseActionUses(file: string, text: string): Entry[] {
  return [...text.matchAll(ACTION_USE)].flatMap(([, name, sha, tag]) =>
    name && sha ? [{ kind: "action" as const, name, version: sha, file, ...(tag ? { hint: tag } : {}) }] : [],
  )
}

export function parseImageRefs(file: string, text: string): Entry[] {
  return [...text.matchAll(IMAGE_REF)].flatMap(([, name, tag, digest]) =>
    name && digest ? [{ kind: "image" as const, name, version: digest, file, ...(tag ? { hint: tag } : {}) }] : [],
  )
}

export function parseToolsLock(file: string, text: string): Entry[] {
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed) || !isRecord(parsed.tools)) return []
  const entries: Entry[] = []
  for (const [key, tool] of Object.entries(parsed.tools)) {
    if (!isRecord(tool) || typeof tool.version !== "string" || typeof tool.repository !== "string") continue
    const repository = tool.repository.replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "")
    entries.push({ kind: "tool", name: repository, version: tool.version, file, hint: key })
  }
  return entries
}

export function parseProviderLock(file: string, text: string): Entry[] {
  return [...text.replace(/\r\n/g, "\n").matchAll(PROVIDER_BLOCK)].flatMap(([, name, version]) =>
    name && version ? [{ kind: "provider" as const, name, version, file }] : [],
  )
}

export function entryKey(entry: Entry): string {
  return `${entry.kind}\u0000${entry.name}\u0000${entry.version}`
}

export function newEntries(head: Entry[], base: Entry[]): Entry[] {
  const known = new Set(base.map(entryKey))
  const seen = new Set<string>()
  return head.filter((entry) => {
    const key = entryKey(entry)
    if (known.has(key) || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
