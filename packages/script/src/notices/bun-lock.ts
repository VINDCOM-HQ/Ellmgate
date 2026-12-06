import path from "node:path"
import { z } from "zod"

const DependencyMap = z.record(z.string(), z.string())

const LockWorkspace = z.object({
  name: z.string().optional(),
  dependencies: DependencyMap.optional(),
  devDependencies: DependencyMap.optional(),
  optionalDependencies: DependencyMap.optional(),
  peerDependencies: DependencyMap.optional(),
})

const PackageMeta = z.object({
  dependencies: DependencyMap.optional(),
  peerDependencies: DependencyMap.optional(),
  optionalPeers: z.array(z.string()).optional(),
})
type PackageMeta = z.infer<typeof PackageMeta>

export const BunLock = z.object({
  workspaces: z.record(z.string(), LockWorkspace),
  packages: z.record(z.string(), z.array(z.unknown()).min(1)),
})
export type BunLock = z.infer<typeof BunLock>

export type LockedPackage = {
  readonly key: string
  readonly name: string
  readonly version: string
  readonly workspace: string
  readonly meta: PackageMeta
}

export function parseBunLock(text: string): BunLock {
  const json = text.replace(/,(\s*[}\]])/g, "$1")
  const parsed = BunLock.safeParse(JSON.parse(json))
  if (!parsed.success) throw new Error("bun.lock has an unexpected shape")
  return parsed.data
}

export async function readBunLock(lockRoot: string): Promise<BunLock> {
  const file = Bun.file(path.join(lockRoot, "bun.lock"))
  if (!(await file.exists())) throw new Error(`${path.join(lockRoot, "bun.lock")} is missing`)
  return parseBunLock(await file.text())
}

function splitIdent(ident: string): { name: string; version: string } {
  const at = ident.lastIndexOf("@")
  if (at <= 0) throw new Error(`bun.lock entry ${ident} has no version`)
  return { name: ident.slice(0, at), version: ident.slice(at + 1) }
}

export function lockedPackage(lock: BunLock, key: string): LockedPackage | undefined {
  const entry = lock.packages[key]
  if (entry === undefined) return undefined
  const ident = z.string().parse(entry[0])
  const { name, version } = splitIdent(ident)
  const workspace = version.startsWith("workspace:") ? version.slice("workspace:".length) : ""
  const metaCandidate = entry.slice(1).find((part) => typeof part === "object" && part !== null)
  const meta = PackageMeta.safeParse(metaCandidate ?? {})
  return { key, name, version, workspace, meta: meta.success ? meta.data : {} }
}

export function keySegments(key: string): string[] {
  const parts = key.split("/")
  return parts.reduce<string[]>((segments, part) => {
    const last = segments.at(-1)
    if (last !== undefined && last.startsWith("@") && !last.includes("/")) {
      return [...segments.slice(0, -1), `${last}/${part}`]
    }
    return [...segments, part]
  }, [])
}

export function resolveFrom(lock: BunLock, parentKey: string, dependency: string): LockedPackage | undefined {
  const segments = parentKey === "" ? [] : keySegments(parentKey)
  const candidates = segments.map((_, index) => [...segments.slice(0, segments.length - index), dependency].join("/"))
  const found = [...candidates, dependency].find((candidate) => lock.packages[candidate] !== undefined)
  return found === undefined ? undefined : lockedPackage(lock, found)
}

export function runtimeDependencies(meta: PackageMeta): string[] {
  const optionalPeers = new Set(meta.optionalPeers ?? [])
  const peers = Object.keys(meta.peerDependencies ?? {}).filter((name) => !optionalPeers.has(name))
  return [...Object.keys(meta.dependencies ?? {}), ...peers]
}

export function workspaceDependencies(
  lock: BunLock,
  workspacePath: string,
  options: { dependencies: boolean; bundledDev: readonly string[] },
): string[] {
  const workspace = lock.workspaces[workspacePath]
  if (workspace === undefined) throw new Error(`bun.lock has no workspace ${workspacePath || "(root)"}`)
  const declaredDev = Object.keys(workspace.devDependencies ?? {})
  const missing = options.bundledDev.filter((name) => !declaredDev.includes(name))
  if (missing.length > 0) {
    throw new Error(`${workspacePath || "(root)"} does not declare bundled dev dependencies: ${missing.join(", ")}`)
  }
  const prod = options.dependencies ? Object.keys(workspace.dependencies ?? {}) : []
  return [...prod, ...options.bundledDev]
}
