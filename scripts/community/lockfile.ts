import { isExcluded } from "./editions"

export const COMMUNITY_LOCKFILE = "bun.lock"

type DependencyMap = Record<string, string>

type Workspace = {
  readonly name?: string
  readonly dependencies?: DependencyMap
  readonly devDependencies?: DependencyMap
  readonly optionalDependencies?: DependencyMap
  readonly peerDependencies?: DependencyMap
}

export type BunLock = {
  readonly workspaces: Record<string, Workspace>
  readonly packages: Record<string, readonly unknown[]>
}

export type LockfileDiff = {
  readonly removedPackages: readonly string[]
  readonly addedPackages: readonly string[]
  readonly removedWorkspaces: readonly string[]
  readonly unexpectedRemovals: readonly string[]
  readonly unexpectedWorkspaceRemovals: readonly string[]
}

export function stripTrailingCommas(text: string): string {
  let output = ""
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ""
    if (inString) {
      output += char
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      output += char
      continue
    }
    if (char === ",") {
      const rest = text.slice(index + 1)
      const next = rest.trimStart()[0]
      if (next === "}" || next === "]") continue
    }
    output += char
  }
  return output
}

export function parseBunLock(text: string): BunLock {
  const parsed = JSON.parse(stripTrailingCommas(text)) as Partial<BunLock>
  return { workspaces: parsed.workspaces ?? {}, packages: parsed.packages ?? {} }
}

function dependencyNames(source: Workspace | Record<string, unknown> | undefined): string[] {
  if (!source) return []
  const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const
  return fields.flatMap((field) => {
    const section = (source as Record<string, unknown>)[field]
    return section && typeof section === "object" ? Object.keys(section as Record<string, unknown>) : []
  })
}

function keyNames(key: string): string[] {
  const parts = key.split("/")
  const names: string[] = []
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? ""
    if (part.startsWith("@") && index + 1 < parts.length) {
      names.push(`${part}/${parts[index + 1]}`)
      index += 1
    } else {
      names.push(part)
    }
  }
  return names
}

function resolveKey(lock: BunLock, context: string, name: string): string | null {
  const scope = context.length > 0 ? keyNames(context) : []
  for (let depth = scope.length; depth >= 0; depth -= 1) {
    const candidate = [...scope.slice(0, depth), name].join("/")
    if (candidate in lock.packages) return candidate
  }
  return null
}

function workspacePathOf(entry: readonly unknown[] | undefined): string | null {
  const ident = typeof entry?.[0] === "string" ? entry[0] : ""
  const marker = ident.indexOf("@workspace:")
  return marker === -1 ? null : ident.slice(marker + "@workspace:".length)
}

function packageInfo(entry: readonly unknown[]): Record<string, unknown> | undefined {
  return entry.find(
    (item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item),
  )
}

export function closure(lock: BunLock, workspacePaths: readonly string[], skipNames: ReadonlySet<string>): Set<string> {
  const seen = new Set<string>()
  const queue: Array<{ context: string; names: string[] }> = workspacePaths.map((path) => {
    const workspace = lock.workspaces[path]
    return { context: workspace?.name ?? "", names: dependencyNames(workspace).filter((name) => !skipNames.has(name)) }
  })
  while (queue.length > 0) {
    const next = queue.shift()
    if (!next) break
    for (const name of next.names) {
      const key = resolveKey(lock, next.context, name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      const entry = lock.packages[key] ?? []
      const workspacePath = workspacePathOf(entry)
      const nested = workspacePath !== null ? lock.workspaces[workspacePath] : packageInfo(entry)
      queue.push({ context: key, names: dependencyNames(nested) })
    }
  }
  return seen
}

function identOf(entry: readonly unknown[] | undefined): string | null {
  return typeof entry?.[0] === "string" ? entry[0] : null
}

export function rehoisted(before: BunLock, after: BunLock, key: string): boolean {
  const names = keyNames(key)
  const name = names[names.length - 1]
  if (name === undefined || names.length < 2) return false
  const parent = names.slice(0, -1).join("/")
  const resolved = resolveKey(after, parent, name)
  return resolved !== null && identOf(after.packages[resolved]) === identOf(before.packages[key])
}

export function diffLockfiles(
  before: BunLock,
  after: BunLock,
  excludePaths: readonly string[],
  enterpriseNames: ReadonlySet<string>,
): LockfileDiff {
  const workspacePaths = Object.keys(before.workspaces)
  const enterpriseWorkspaces = workspacePaths.filter((path) => path !== "" && isExcluded(path, excludePaths))
  const communityWorkspaces = workspacePaths.filter((path) => !enterpriseWorkspaces.includes(path))
  const enterpriseClosure = new Set([...closure(before, enterpriseWorkspaces, new Set()), ...enterpriseNames])
  const communityClosure = closure(before, communityWorkspaces, enterpriseNames)
  const removedPackages = Object.keys(before.packages).filter((key) => !(key in after.packages))
  const addedPackages = Object.keys(after.packages).filter((key) => !(key in before.packages))
  const removedWorkspaces = workspacePaths.filter((path) => !(path in after.workspaces))
  return {
    removedPackages,
    addedPackages,
    removedWorkspaces,
    unexpectedRemovals: removedPackages.filter(
      (key) => (!enterpriseClosure.has(key) || communityClosure.has(key)) && !rehoisted(before, after, key),
    ),
    unexpectedWorkspaceRemovals: removedWorkspaces.filter((path) => !isExcluded(path, excludePaths)),
  }
}

export function enterpriseLockEntries(
  lock: BunLock,
  excludePaths: readonly string[],
  enterpriseNames: ReadonlySet<string>,
): string[] {
  const workspaces = Object.entries(lock.workspaces).flatMap(([path, workspace]) => [
    ...(path !== "" && isExcluded(path, excludePaths) ? [`workspace ${path}`] : []),
    ...dependencyNames(workspace)
      .filter((name) => enterpriseNames.has(name))
      .map((name) => `workspace ${path === "" ? "(root)" : path} depends on ${name}`),
  ])
  const packages = Object.entries(lock.packages)
    .filter(([key, entry]) => {
      const workspacePath = workspacePathOf(entry)
      return (
        keyNames(key).some((name) => enterpriseNames.has(name)) ||
        (workspacePath !== null && isExcluded(workspacePath, excludePaths))
      )
    })
    .map(([key]) => `package ${key}`)
  return [...workspaces, ...packages]
}
