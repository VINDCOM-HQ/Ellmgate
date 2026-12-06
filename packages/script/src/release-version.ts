import { ProductVersion } from "@vindcom/platform-core/version/product-version"

const twoDigits = (value: number) => String(value).padStart(2, "0")

export function buildStamp(at: Date): string {
  return [
    String(at.getUTCFullYear()),
    twoDigits(at.getUTCMonth() + 1),
    twoDigits(at.getUTCDate()),
    twoDigits(at.getUTCHours()),
    twoDigits(at.getUTCMinutes()),
  ].join("")
}

export function devVersion(line: string, at: Date): string {
  return ProductVersion.Version.parse(`${line}-dev.${buildStamp(at)}`)
}

export function releasedVersions(tags: readonly string[]): string[] {
  return tags.flatMap((tag) => {
    const version = ProductVersion.versionFromTag(tag.trim())
    return version ? [version] : []
  })
}

export function nextBetaVersion(line: string, tags: readonly string[]): string {
  const prefix = `${line}-beta.`
  const numbers = releasedVersions(tags)
    .filter((version) => version.startsWith(prefix))
    .map((version) => Number(version.slice(prefix.length)))
    .filter((value) => Number.isSafeInteger(value))
  return ProductVersion.Version.parse(`${prefix}${Math.max(0, ...numbers) + 1}`)
}

export function latestReleasedVersion(tags: readonly string[]): string | undefined {
  return releasedVersions(tags).reduce<string | undefined>(
    (latest, version) => (latest === undefined || ProductVersion.compare(version, latest) > 0 ? version : latest),
    undefined,
  )
}

export function releaseLineOf(version: string): string {
  return ProductVersion.parse(version).core.join(".")
}

export type VersionRequest = {
  readonly file: ProductVersion.File
  readonly override?: string
  readonly tags: readonly string[]
  readonly at: Date
}

function versionForChannel(request: VersionRequest): string {
  const line = request.file.product
  if (request.file.channel === "stable") return line
  if (request.file.channel === "beta") return nextBetaVersion(line, request.tags)
  return devVersion(line, request.at)
}

function checkedOverride(override: string, line: string): string {
  const parsed = ProductVersion.Version.safeParse(override.trim())
  if (!parsed.success) throw new Error(`refusing to release malformed version ${JSON.stringify(override)}`)
  if (parsed.data.includes("+")) throw new Error(`release version ${parsed.data} must not carry build metadata`)
  if (releaseLineOf(parsed.data) !== line) {
    throw new Error(`release version ${parsed.data} is not on the release line ${line} from release/version.json`)
  }
  return parsed.data
}

export function chooseReleaseVersion(request: VersionRequest): string {
  const version = request.override?.trim()
    ? checkedOverride(request.override, request.file.product)
    : versionForChannel(request)
  const latest = latestReleasedVersion(request.tags)
  if (latest !== undefined && ProductVersion.compare(version, latest) <= 0) {
    throw new Error(`release version ${version} is not greater than the latest release ${latest}`)
  }
  return version
}
