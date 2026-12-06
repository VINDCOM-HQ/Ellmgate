import { ProductVersion } from "@ellmgate-ai/script"

export const LOCAL_BUILD = "local"
export const DEB_REVISION = "1"
export const RPM_RELEASE = "1"

const MSI_LIMITS = [255, 255, 65535] as const
const RPM_UNSAFE = /-/

export type Architecture = "x64" | "arm64"

export type VersionSource = {
  readonly file: ProductVersion.File
  readonly stamped?: string
  readonly release: boolean
}

export type SplitVersion = {
  readonly core: readonly [number, number, number]
  readonly pre: string
  readonly build: string
}

export type RpmVersion = {
  readonly version: string
  readonly release: string
}

export function packageVersion(source: VersionSource): string {
  const stamped = source.stamped?.trim()
  if (!stamped) {
    if (source.release) throw new Error("ELLMGATE_RELEASE=1 needs ELLMGATE_VERSION to be set to the release version")
    return `${source.file.product}+${LOCAL_BUILD}`
  }
  const parsed = ProductVersion.Version.safeParse(stamped)
  if (!parsed.success) throw new Error(`ELLMGATE_VERSION ${JSON.stringify(stamped)} is not a SemVer 2.0.0 version`)
  const line = splitVersion(parsed.data).core.join(".")
  if (line !== source.file.product) {
    throw new Error(`ELLMGATE_VERSION ${parsed.data} is not on the release line ${source.file.product}`)
  }
  return parsed.data
}

export function splitVersion(version: string): SplitVersion {
  const valid = ProductVersion.Version.parse(version)
  const plus = valid.indexOf("+")
  const withoutBuild = plus === -1 ? valid : valid.slice(0, plus)
  const build = plus === -1 ? "" : valid.slice(plus + 1)
  const dash = withoutBuild.indexOf("-")
  const coreText = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)
  const pre = dash === -1 ? "" : withoutBuild.slice(dash + 1)
  const [major = 0, minor = 0, patch = 0] = coreText.split(".").map(Number)
  return { core: [major, minor, patch], pre, build }
}

export function msiVersion(version: string): string {
  const { core } = splitVersion(version)
  core.forEach((part, index) => {
    const limit = MSI_LIMITS[index] ?? 0
    if (part > limit) throw new Error(`${version} cannot be an MSI ProductVersion: field ${index + 1} exceeds ${limit}`)
  })
  return core.join(".")
}

function upstream(version: string): string {
  const { core, pre, build } = splitVersion(version)
  return [core.join("."), pre ? `~${pre}` : "", build ? `+${build}` : ""].join("")
}

export function debVersion(version: string): string {
  return `${upstream(version)}-${DEB_REVISION}`
}

export function rpmVersion(version: string): RpmVersion {
  const { pre, build } = splitVersion(version)
  if (RPM_UNSAFE.test(pre) || RPM_UNSAFE.test(build)) {
    throw new Error(`${version} cannot be an RPM version: pre-release and build identifiers must not contain "-"`)
  }
  return { version: upstream(version), release: RPM_RELEASE }
}

export function macosBundleVersion(version: string): string {
  return splitVersion(version).core.join(".")
}

export function debArchitecture(arch: Architecture): string {
  return arch === "x64" ? "amd64" : "arm64"
}

export function rpmArchitecture(arch: Architecture): string {
  return arch === "x64" ? "x86_64" : "aarch64"
}

export const ArtefactName = {
  msi: (version: string, arch: Architecture) => `Ellmgate-${version}-windows-${arch}.msi`,
  pkg: (version: string) => `Ellmgate-${version}-macos.pkg`,
  deb: (name: string, version: string, arch: Architecture) => `${name}_${version}_${debArchitecture(arch)}.deb`,
  rpm: (name: string, version: string, arch: Architecture) => `${name}-${version}.${rpmArchitecture(arch)}.rpm`,
} as const

export function parseArchitecture(value: string | undefined): Architecture {
  if (value === undefined || value === "x64") return "x64"
  if (value === "arm64") return "arm64"
  throw new Error(`architecture must be x64 or arm64, not ${JSON.stringify(value)}`)
}
