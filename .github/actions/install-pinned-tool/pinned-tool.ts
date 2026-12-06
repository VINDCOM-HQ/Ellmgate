export type ArchiveKind = "tar.gz" | "zip" | "none"

export type PinnedAsset = {
  readonly url: string
  readonly sha256: string
  readonly archive: ArchiveKind
  readonly member: string
  readonly binarySha256?: string
}

export type PinnedTool = {
  readonly name: string
  readonly version: string
  readonly asset: PinnedAsset
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PLATFORM = /^[a-z0-9]+-[a-z0-9_]+$/
const SHA256 = /^[0-9a-f]{64}$/
const VERSION = /^v?[0-9]+(\.[0-9]+){1,3}([-+][0-9A-Za-z.-]+)?$/
const MEMBER = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
const ARCHIVES: readonly ArchiveKind[] = ["tar.gz", "zip", "none"]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isArchiveKind(value: unknown): value is ArchiveKind {
  return ARCHIVES.some((kind) => kind === value)
}

function requireString(value: unknown, label: string, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`tools.lock.json: ${label} is missing or malformed`)
  }
  return value
}

function parseUrl(value: unknown, label: string): string {
  const raw = requireString(value, label, /^https:\/\/\S+$/)
  const url = new URL(raw)
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw new Error(`tools.lock.json: ${label} must be a plain https URL`)
  }
  return url.toString()
}

function parseMember(value: unknown, label: string): string {
  const member = requireString(value, label, MEMBER)
  if (member.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`tools.lock.json: ${label} must not traverse directories`)
  }
  return member
}

function parseArchive(value: unknown, label: string): ArchiveKind {
  if (!isArchiveKind(value)) {
    throw new Error(`tools.lock.json: ${label} must be tar.gz, zip or none`)
  }
  return value
}

export function resolvePinnedTool(lock: unknown, name: string, platform: string): PinnedTool {
  requireString(name, "tool name", NAME)
  requireString(platform, "platform", PLATFORM)
  if (!isRecord(lock) || !isRecord(lock.tools)) throw new Error("tools.lock.json: no tools object")
  const entry = lock.tools[name]
  if (!isRecord(entry)) throw new Error(`tools.lock.json: no entry for ${name}`)
  const version = requireString(entry.version, `${name}.version`, VERSION)
  if (!isRecord(entry.platforms)) throw new Error(`tools.lock.json: ${name}.platforms is missing`)
  const asset = entry.platforms[platform]
  if (!isRecord(asset)) throw new Error(`tools.lock.json: ${name} has no ${platform} asset`)
  const label = `${name}.platforms.${platform}`
  const binarySha256 =
    asset.binarySha256 === undefined ? undefined : requireString(asset.binarySha256, `${label}.binarySha256`, SHA256)
  return {
    name,
    version,
    asset: {
      url: parseUrl(asset.url, `${label}.url`),
      sha256: requireString(asset.sha256, `${label}.sha256`, SHA256),
      archive: parseArchive(asset.archive, `${label}.archive`),
      member: parseMember(asset.member, `${label}.member`),
      ...(binarySha256 === undefined ? {} : { binarySha256 }),
    },
  }
}

export function listPinnedAssets(lock: unknown): ReadonlyArray<readonly [string, string]> {
  if (!isRecord(lock) || !isRecord(lock.tools)) throw new Error("tools.lock.json: no tools object")
  return Object.entries(lock.tools).flatMap(([name, entry]) =>
    isRecord(entry) && isRecord(entry.platforms)
      ? Object.keys(entry.platforms).map((platform) => [name, platform] as const)
      : [],
  )
}

export function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
}

export function verifyDigest(bytes: Uint8Array, expected: string): void {
  const actual = sha256Hex(bytes)
  if (actual !== expected) {
    throw new Error(`sha256 mismatch: expected ${expected}, got ${actual}`)
  }
}
