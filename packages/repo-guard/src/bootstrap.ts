import { spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import {
  binaryName,
  currentPlatform,
  toolDirectory,
  type Platform,
  type PlatformAsset,
  type ToolsLock,
} from "./tools-lock"

export type Fetcher = (url: string) => Promise<Uint8Array>

export type InstallResult = { readonly tool: string; readonly path: string; readonly status: "installed" | "cached" }

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export function sha256File(path: string): string {
  return sha256Bytes(readFileSync(path))
}

export const httpsFetcher: Fetcher = async (url) => {
  const response = await fetch(url, { redirect: "follow" })
  if (!response.ok) throw new Error(`download failed with HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

function tarCommand(): string {
  if (process.platform !== "win32") return "tar"
  const systemTar = join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe")
  return existsSync(systemTar) ? systemTar : "tar"
}

function extractMember(archivePath: string, asset: PlatformAsset, into: string): string {
  const staging = join(into, `.extract-${randomBytes(6).toString("hex")}`)
  mkdirSync(staging, { recursive: true })
  const result = spawnSync(tarCommand(), ["-xf", archivePath, "-C", staging, asset.member], { encoding: "utf8" })
  if (result.status !== 0) {
    rmSync(staging, { recursive: true, force: true })
    throw new Error(`could not extract ${asset.member}: ${(result.stderr ?? "").trim()}`)
  }
  const extracted = join(staging, asset.member)
  const target = join(into, binaryName(asset))
  renameSync(extracted, target)
  rmSync(staging, { recursive: true, force: true })
  return target
}

function moveInto(source: string, target: string): string {
  renameSync(source, target)
  return target
}

function cachedIsValid(path: string, asset: PlatformAsset): boolean {
  if (!existsSync(path)) return false
  return asset.binarySha256 === undefined || sha256File(path) === asset.binarySha256
}

function assertInside(root: string, path: string): void {
  const base = resolve(root)
  if (!resolve(path).startsWith(base)) throw new Error("refusing to write outside the tool cache")
}

export async function installAsset(
  tool: string,
  version: string,
  platform: Platform,
  asset: PlatformAsset,
  cacheRoot: string,
  fetcher: Fetcher = httpsFetcher,
): Promise<InstallResult> {
  const directory = toolDirectory(cacheRoot, tool, version, platform)
  const target = join(directory, binaryName(asset))
  assertInside(cacheRoot, target)
  if (cachedIsValid(target, asset)) return { tool, path: target, status: "cached" }
  const bytes = await fetcher(asset.url)
  const actual = sha256Bytes(bytes)
  if (actual !== asset.sha256) {
    throw new Error(
      `${tool} ${version} download hash mismatch: expected ${asset.sha256}, got ${actual}; nothing was installed`,
    )
  }
  mkdirSync(directory, { recursive: true })
  rmSync(target, { force: true })
  const download = join(directory, `.download-${randomBytes(6).toString("hex")}`)
  writeFileSync(download, bytes)
  const installed = asset.archive === "none" ? moveInto(download, target) : extractMember(download, asset, directory)
  rmSync(download, { force: true })
  if (asset.binarySha256 !== undefined && sha256File(installed) !== asset.binarySha256) {
    rmSync(installed, { force: true })
    throw new Error(`${tool} ${version} binary hash does not match ${dirname(installed)}; nothing was installed`)
  }
  chmodSync(installed, 0o755)
  return { tool, path: installed, status: "installed" }
}

export async function bootstrapTools(
  lock: ToolsLock,
  options: {
    readonly cacheRoot: string
    readonly tools: readonly string[]
    readonly platform?: Platform | null
    readonly fetcher?: Fetcher
  },
): Promise<InstallResult[]> {
  const platform = options.platform ?? currentPlatform()
  if (platform === null) throw new Error(`no pinned tools for ${process.platform}-${process.arch}`)
  const results: InstallResult[] = []
  for (const tool of options.tools) {
    const entry = lock.tools[tool]
    if (!entry) throw new Error(`tools.lock.json does not pin ${tool}`)
    const asset = entry.platforms[platform]
    if (!asset) throw new Error(`tools.lock.json has no ${tool} build for ${platform}`)
    results.push(await installAsset(tool, entry.version, platform, asset, options.cacheRoot, options.fetcher))
  }
  return results
}

export function hookTools(lock: ToolsLock): string[] {
  return Object.entries(lock.tools)
    .filter(([, entry]) => entry.usedBy.includes("hooks"))
    .map(([name]) => name)
}
