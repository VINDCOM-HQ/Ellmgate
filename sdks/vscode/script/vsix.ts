import { inflateRawSync } from "node:zlib"
import { z } from "zod"

const NUMBER = "(?:0|[1-9][0-9]*)"
const IDENTIFIER = "[0-9A-Za-z-]+"
const SEMVER = new RegExp(
  `^(${NUMBER}\\.${NUMBER}\\.${NUMBER})(?:-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?(?:\\+${IDENTIFIER}(?:\\.${IDENTIFIER})*)?$`,
)
const RELEASE_LINE = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}$`)

export const ReleaseFile = z.object({ product: z.string().regex(RELEASE_LINE, "must be MAJOR.MINOR.PATCH") })
export const ExtensionManifest = z.object({ name: z.string().min(1), version: z.string().min(1) })

export const BINARY_EXTENSIONS: readonly string[] = [
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".node",
  ".pdb",
  ".msi",
  ".pkg",
  ".deb",
  ".rpm",
]
export const BINARY_NAMES: readonly string[] = [
  "ellmgate-engine",
  "ellmgate-tui",
  "ellmgate-netproxy",
  "ellmgate-sandbox",
  "ellmgate-keychain-helper",
]

export type VersionInput = {
  readonly product: string
  readonly packageVersion: string
  readonly stamped: string | undefined
}

export function releaseVersion(input: VersionInput): string {
  const expected = input.stamped?.trim() || input.product
  const match = SEMVER.exec(expected)
  if (!match) throw new Error(`ELLMGATE_VERSION ${JSON.stringify(expected)} is not a SemVer version`)
  if (expected.includes("+")) throw new Error(`the VSIX version ${expected} must not carry build metadata`)
  if (match[1] !== input.product) {
    throw new Error(
      `the VSIX version ${expected} is not on the release line ${input.product} from release/version.json`,
    )
  }
  if (input.packageVersion !== expected) {
    throw new Error(
      `sdks/vscode/package.json is at ${input.packageVersion}, but the release version is ${expected}; stamp the manifests with script/publish.ts first`,
    )
  }
  return expected
}

export function vsixFileName(version: string): string {
  return `ellmgate-${version}.vsix`
}

export type ZipEntry = {
  readonly name: string
  readonly method: number
  readonly compressedSize: number
  readonly localOffset: number
}

const END_OF_DIRECTORY = 0x06054b50
const DIRECTORY_ENTRY = 0x02014b50
const LOCAL_HEADER = 0x04034b50
const STORED = 0
const DEFLATED = 8

function endOfDirectory(zip: Buffer): number {
  const earliest = Math.max(0, zip.length - 0xffff - 22)
  for (let offset = zip.length - 22; offset >= earliest; offset -= 1) {
    if (zip.readUInt32LE(offset) === END_OF_DIRECTORY) return offset
  }
  throw new Error("the VSIX is not a zip archive")
}

export function zipEntries(zip: Buffer): readonly ZipEntry[] {
  const end = endOfDirectory(zip)
  const count = zip.readUInt16LE(end + 10)
  const start = zip.readUInt32LE(end + 16)
  const step = (offset: number, left: number, found: readonly ZipEntry[]): readonly ZipEntry[] => {
    if (left === 0) return found
    if (zip.readUInt32LE(offset) !== DIRECTORY_ENTRY) throw new Error("the VSIX central directory is damaged")
    const nameLength = zip.readUInt16LE(offset + 28)
    const extraLength = zip.readUInt16LE(offset + 30)
    const commentLength = zip.readUInt16LE(offset + 32)
    const entry: ZipEntry = {
      name: zip.toString("utf8", offset + 46, offset + 46 + nameLength),
      method: zip.readUInt16LE(offset + 10),
      compressedSize: zip.readUInt32LE(offset + 20),
      localOffset: zip.readUInt32LE(offset + 42),
    }
    return step(offset + 46 + nameLength + extraLength + commentLength, left - 1, [...found, entry])
  }
  return step(start, count, [])
}

export function zipText(zip: Buffer, entry: ZipEntry): string {
  if (zip.readUInt32LE(entry.localOffset) !== LOCAL_HEADER) throw new Error(`the VSIX entry ${entry.name} is damaged`)
  const nameLength = zip.readUInt16LE(entry.localOffset + 26)
  const extraLength = zip.readUInt16LE(entry.localOffset + 28)
  const start = entry.localOffset + 30 + nameLength + extraLength
  const data = zip.subarray(start, start + entry.compressedSize)
  if (entry.method === STORED) return data.toString("utf8")
  if (entry.method === DEFLATED) return inflateRawSync(data).toString("utf8")
  throw new Error(`the VSIX entry ${entry.name} uses unsupported compression ${entry.method}`)
}

function baseName(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1).toLowerCase()
}

export function forbiddenEntry(name: string): string | undefined {
  const base = baseName(name)
  if (name.startsWith("extension/bin/")) return `${name}: the bin folder is for development builds only`
  if (BINARY_EXTENSIONS.some((extension) => base.endsWith(extension))) return `${name}: a native binary`
  if (BINARY_NAMES.includes(base.replace(/\.exe$/, ""))) return `${name}: an Ellmgate binary`
  if (base.endsWith(".schema.json")) return `${name}: the engine config schema is never shipped`
  return undefined
}

function manifestVersion(xml: string): string | undefined {
  return /<Identity\b[^>]*\sVersion="([^"]+)"/.exec(xml)?.[1]
}

export function vsixProblems(zip: Buffer, expected: string): readonly string[] {
  const entries = zipEntries(zip)
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  const forbidden = entries.flatMap((entry) => {
    const reason = forbiddenEntry(entry.name)
    return reason === undefined ? [] : [reason]
  })
  const packageEntry = byName.get("extension/package.json")
  const vsixManifest = byName.get("extension.vsixmanifest")
  const packageVersion =
    packageEntry === undefined ? undefined : ExtensionManifest.parse(JSON.parse(zipText(zip, packageEntry))).version
  const identityVersion = vsixManifest === undefined ? undefined : manifestVersion(zipText(zip, vsixManifest))
  return [
    ...forbidden,
    ...(packageVersion === expected
      ? []
      : [`extension/package.json version is ${packageVersion}, expected ${expected}`]),
    ...(identityVersion === expected
      ? []
      : [`extension.vsixmanifest version is ${identityVersion}, expected ${expected}`]),
  ]
}
