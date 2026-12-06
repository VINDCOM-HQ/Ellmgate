import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { childEnv, run } from "./processes"

export const VERIFIED_BUILD_ATTEMPTS = 3

const SCAN_CHUNK_BYTES = 8 * 1024 * 1024

export type MissingFeatures = (binary: string) => readonly string[]

export type VerifiedBuildSpec = {
  readonly label: string
  readonly targetBinary: string
  readonly staleOutputs: () => readonly string[]
  readonly copyTo: string
  readonly build: () => void
  readonly missingFeatures: MissingFeatures
}

export function executableName(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? `${name}.exe` : name
}

export function bareFeature(feature: string): string {
  return feature.slice(feature.lastIndexOf("/") + 1)
}

export function featureKey(features: readonly string[]): string {
  const bare = [...new Set(features.map(bareFeature))].sort()
  return bare.length === 0 ? "default" : bare.join("+")
}

export function verifiedBuildPath(
  stateDir: string,
  bin: string,
  features: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  return join(stateDir, "builds", `${bin}-${featureKey(features)}`, executableName(bin, platform))
}

const CARGO_HASH_SUFFIX = /^-[0-9a-f]{16}$/

function isCargoOutput(name: string, crate: string, ext: string): boolean {
  if (name.length < crate.length + ext.length || !name.startsWith(crate) || !name.endsWith(ext)) return false
  const suffix = name.slice(crate.length, name.length - ext.length)
  return suffix === "" || CARGO_HASH_SUFFIX.test(suffix)
}

export function cargoBinaryOutputs(
  targetDir: string,
  bin: string,
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  const exe = executableName(bin, platform)
  const crate = bin.replaceAll("-", "_")
  const ext = platform === "win32" ? ".exe" : ""
  const deps = join(targetDir, "debug", "deps")
  const linked = existsSync(deps) ? readdirSync(deps).filter((name) => isCargoOutput(name, crate, ext)) : []
  return [join(targetDir, "debug", exe), ...linked.map((name) => join(deps, name))]
}

function removeOutput(path: string): void {
  try {
    rmSync(path, { force: true })
  } catch (error) {
    throw new Error(
      `${path} is in use by another process, so the conformance build cannot replace it; stop that process, or set CONFORMANCE_CARGO_TARGET_DIR to a folder of your own`,
      { cause: error },
    )
  }
}

function copyReplacing(from: string, to: string): void {
  if (!existsSync(from)) throw new Error(`cargo reported success but ${from} does not exist`)
  mkdirSync(dirname(to), { recursive: true })
  const staged = `${to}.next`
  copyFileSync(from, staged)
  renameSync(staged, to)
}

export function verifiedBuild(spec: VerifiedBuildSpec, attempts: number = VERIFIED_BUILD_ATTEMPTS): string {
  return attemptBuild(spec, 1, attempts)
}

function attemptBuild(spec: VerifiedBuildSpec, attempt: number, attempts: number): string {
  spec.build()
  copyReplacing(spec.targetBinary, spec.copyTo)
  const missing = spec.missingFeatures(spec.copyTo)
  if (missing.length === 0) return spec.copyTo
  rmSync(spec.copyTo, { force: true })
  if (attempt >= attempts) {
    throw new Error(
      `the ${spec.label} build still lacks ${missing.join(", ")} after ${attempts} builds: another build into the same cargo target folder keeps replacing it with one built without those features. ` +
        "Wait for that build to finish, or set CONFORMANCE_CARGO_TARGET_DIR to a folder of your own",
    )
  }
  for (const path of spec.staleOutputs()) removeOutput(path)
  return attemptBuild(spec, attempt + 1, attempts)
}

export function fileContains(path: string, marker: string): boolean {
  const needle = Buffer.from(marker, "utf8")
  if (needle.length === 0 || needle.length > SCAN_CHUNK_BYTES) throw new Error("a feature marker is 1 byte to 8 MiB")
  const fd = openSync(path, "r")
  try {
    return scanFrom(fd, needle, Buffer.alloc(SCAN_CHUNK_BYTES + needle.length), 0, 0)
  } finally {
    closeSync(fd)
  }
}

function scanFrom(fd: number, needle: Buffer, buffer: Buffer, carried: number, position: number): boolean {
  const read = readSync(fd, buffer, carried, SCAN_CHUNK_BYTES, position)
  const filled = carried + read
  if (buffer.subarray(0, filled).includes(needle)) return true
  if (read === 0) return false
  const keep = Math.min(needle.length - 1, filled)
  buffer.copy(buffer, 0, filled - keep, filled)
  return scanFrom(fd, needle, buffer, keep, position + read)
}

export function markerFeatureProbe(
  markers: Readonly<Record<string, string>>,
  wanted: readonly string[],
): MissingFeatures {
  const byFeature = new Map(Object.entries(markers))
  const checked = [...new Set(wanted.map(bareFeature))].filter((feature) => byFeature.has(feature))
  return (binary) =>
    checked.filter((feature) => {
      const marker = byFeature.get(feature)
      return marker === undefined || !fileContains(binary, marker)
    })
}

export type GuardEnv = (probeDir: string) => Readonly<Record<string, string>>

export function guardFeatureProbe(input: {
  readonly guards: Readonly<Record<string, GuardEnv>>
  readonly wanted: readonly string[]
  readonly probeDir: string
  readonly args: readonly string[]
  readonly homeEnv: (probeDir: string) => Readonly<Record<string, string>>
}): MissingFeatures {
  const guards = new Map(Object.entries(input.guards))
  const checked = [...new Set(input.wanted.map(bareFeature))].filter((feature) => guards.has(feature))
  return (binary) =>
    checked.filter((feature) => {
      const guard = guards.get(feature)
      if (guard === undefined) return true
      const dir = join(input.probeDir, feature)
      mkdirSync(dir, { recursive: true })
      return !run([binary, ...input.args], dir, childEnv({ ...input.homeEnv(dir), ...guard(dir) })).ok
    })
}
