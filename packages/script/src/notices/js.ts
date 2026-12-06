import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { z } from "zod"
import type { JsSource } from "./config"
import type { Component } from "./component"
import {
  type BunLock,
  type LockedPackage,
  readBunLock,
  resolveFrom,
  runtimeDependencies,
  workspaceDependencies,
} from "./bun-lock"

const PackageJson = z.object({
  license: z.union([z.string(), z.object({ type: z.string() })]).optional(),
  licenses: z.array(z.object({ type: z.string() })).optional(),
  repository: z.union([z.string(), z.object({ url: z.string() })]).optional(),
})

export type JsContext = {
  readonly root: string
  readonly excludedWorkspacePrefixes: readonly string[]
}

function packageDirCandidates(lockRoot: string, pkg: LockedPackage): string[] {
  const store = path.join(lockRoot, "node_modules", ".bun")
  const encoded = `${pkg.name.replace("/", "+")}@${pkg.version}`
  const isolated = existsSync(store)
    ? readdirSync(store)
        .filter((entry) => entry === encoded || entry.startsWith(`${encoded}+`))
        .sort()
        .map((entry) => path.join(store, entry, "node_modules", pkg.name))
    : []
  return [...isolated, path.join(lockRoot, "node_modules", pkg.name)]
}

function readVersion(dir: string): string {
  const file = path.join(dir, "package.json")
  if (!existsSync(file)) return ""
  const parsed = z.object({ version: z.string() }).safeParse(JSON.parse(readFileSync(file, "utf8")))
  return parsed.success ? parsed.data.version : ""
}

export function packageDir(lockRoot: string, pkg: LockedPackage): string {
  const dir = packageDirCandidates(lockRoot, pkg).find((candidate) => readVersion(candidate) === pkg.version)
  if (dir === undefined)
    throw new Error(`${pkg.name}@${pkg.version} is not installed under ${lockRoot}; run bun install`)
  return dir
}

function licenceOf(manifest: z.infer<typeof PackageJson>): string {
  if (typeof manifest.license === "string") return manifest.license
  if (manifest.license !== undefined) return manifest.license.type
  const listed = (manifest.licenses ?? []).map((entry) => entry.type)
  return listed.length === 0 ? "UNKNOWN" : listed.join(" OR ")
}

function repositoryOf(manifest: z.infer<typeof PackageJson>): string {
  const raw = typeof manifest.repository === "string" ? manifest.repository : (manifest.repository?.url ?? "")
  return raw
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^github:/, "https://github.com/")
    .replace(/^git@github\.com:/, "https://github.com/")
    .replace(/\.git$/, "")
}

async function toComponent(lockRoot: string, pkg: LockedPackage): Promise<Component> {
  const dir = packageDir(lockRoot, pkg)
  const manifest = PackageJson.parse(await Bun.file(path.join(dir, "package.json")).json())
  return {
    ecosystem: "npm",
    name: pkg.name,
    version: pkg.version,
    licence: licenceOf(manifest),
    repository: repositoryOf(manifest),
    dir,
    licenceFile: "",
  }
}

function isExcluded(context: JsContext, lockRoot: string, workspace: string): boolean {
  const relative = path.relative(context.root, path.join(lockRoot, workspace)).split(path.sep).join("/")
  return context.excludedWorkspacePrefixes.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`))
}

export function lockedClosure(
  lock: BunLock,
  start: { workspace: string; names: readonly string[]; shallow?: readonly string[] },
  skipWorkspace: (workspace: string) => boolean,
): LockedPackage[] {
  const shallow = new Set(start.shallow ?? [])
  const startName = lock.workspaces[start.workspace]?.name ?? ""
  const seen = new Set<string>()
  const found: LockedPackage[] = []
  const queue: { parent: string; name: string }[] = start.names.map((name) => ({ parent: startName, name }))
  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined) break
    const pkg = resolveFrom(lock, next.parent, next.name)
    if (pkg === undefined) throw new Error(`bun.lock cannot resolve ${next.name} for ${next.parent || "(root)"}`)
    if (seen.has(pkg.key)) continue
    seen.add(pkg.key)
    if (pkg.workspace !== "") {
      if (skipWorkspace(pkg.workspace)) continue
      const names = workspaceDependencies(lock, pkg.workspace, { dependencies: true, bundledDev: [] })
      queue.push(...names.map((name) => ({ parent: pkg.name, name })))
      continue
    }
    found.push(pkg)
    if (shallow.has(pkg.name)) continue
    queue.push(...runtimeDependencies(pkg.meta).map((name) => ({ parent: pkg.key, name })))
  }
  return found
}

export async function collectJs(source: JsSource, context: JsContext): Promise<Component[]> {
  const lockRoot = path.join(context.root, source.lockRoot)
  const lock = await readBunLock(lockRoot)
  const declared = workspaceDependencies(lock, source.workspace, {
    dependencies: source.dependencies,
    bundledDev: source.bundledDev,
  })
  const names = source.only.length === 0 ? declared : declared.filter((name) => source.only.includes(name))
  const packages = lockedClosure(lock, { workspace: source.workspace, names, shallow: source.shallow }, (workspace) =>
    isExcluded(context, lockRoot, workspace),
  )
  return Promise.all(packages.map((pkg) => toComponent(lockRoot, pkg)))
}
