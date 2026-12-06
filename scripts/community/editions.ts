import { readFileSync } from "node:fs"
import { join } from "node:path"

export type EnterpriseEntry = {
  readonly id: string
  readonly path: string
  readonly npm: string | null
  readonly crate: string | null
  readonly svelte: boolean
}

export type Editions = {
  readonly enterpriseRoot: string
  readonly excludePaths: readonly string[]
  readonly unscannedPaths: readonly string[]
  readonly enterprise: readonly EnterpriseEntry[]
}

const SAFE_RELATIVE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._@/-]+$/
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const CRATE_NAME = /^[A-Za-z0-9_-]+$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function relativePath(value: unknown, field: string): string {
  if (typeof value !== "string" || !SAFE_RELATIVE_PATH.test(value)) {
    throw new Error(`editions.json: ${field} must be a repository-relative path`)
  }
  return value.replace(/\/+$/, "")
}

function nullableName(value: unknown, field: string, pattern: RegExp): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`editions.json: ${field} is not a valid name`)
  }
  return value
}

function svelteFlag(value: unknown, npm: string | null, field: string): boolean {
  if (value === undefined) return false
  if (typeof value !== "boolean") throw new Error(`editions.json: ${field} must be a boolean`)
  if (value && npm === null) throw new Error(`editions.json: ${field} requires an npm package`)
  return value
}

function parseEntry(value: unknown, index: number): EnterpriseEntry {
  if (!isRecord(value)) throw new Error(`editions.json: enterprise[${index}] must be an object`)
  if (typeof value.id !== "string" || value.id.length === 0) {
    throw new Error(`editions.json: enterprise[${index}].id is required`)
  }
  const npm = nullableName(value.npm, `enterprise[${index}].npm`, NPM_NAME)
  return {
    id: value.id,
    path: relativePath(value.path, `enterprise[${index}].path`),
    npm,
    crate: nullableName(value.crate, `enterprise[${index}].crate`, CRATE_NAME),
    svelte: svelteFlag(value.svelte, npm, `enterprise[${index}].svelte`),
  }
}

function parseUnscannedPaths(value: unknown, excludePaths: readonly string[]): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error("editions.json: communityExport.unscannedPaths must be an array")
  return value.map((entry, index) => {
    const path = relativePath(entry, `communityExport.unscannedPaths[${index}]`)
    if (!excludePaths.includes(path)) {
      throw new Error(`editions.json: communityExport.unscannedPaths[${index}] must also be in excludePaths`)
    }
    return path
  })
}

export function parseEditions(raw: unknown): Editions {
  if (!isRecord(raw)) throw new Error("editions.json: root must be an object")
  const enterpriseRoot = relativePath(raw.enterpriseRoot, "enterpriseRoot")
  const exportSection = raw.communityExport
  if (!isRecord(exportSection) || !Array.isArray(exportSection.excludePaths)) {
    throw new Error("editions.json: communityExport.excludePaths must be an array")
  }
  const excludePaths = exportSection.excludePaths.map((entry, index) =>
    relativePath(entry, `communityExport.excludePaths[${index}]`),
  )
  if (!excludePaths.includes(enterpriseRoot)) {
    throw new Error("editions.json: communityExport.excludePaths must include the enterpriseRoot")
  }
  const unscannedPaths = parseUnscannedPaths(exportSection.unscannedPaths, excludePaths)
  if (!Array.isArray(raw.enterprise)) throw new Error("editions.json: enterprise must be an array")
  return { enterpriseRoot, excludePaths, unscannedPaths, enterprise: raw.enterprise.map(parseEntry) }
}

export function loadEditions(repoRoot: string): Editions {
  return parseEditions(JSON.parse(readFileSync(join(repoRoot, "editions.json"), "utf8")))
}

export function enterpriseNpmNames(editions: Editions): string[] {
  return editions.enterprise.flatMap((entry) => (entry.npm ? [entry.npm] : []))
}

export function enterpriseCrateNames(editions: Editions): string[] {
  return editions.enterprise.flatMap((entry) => (entry.crate ? [entry.crate] : []))
}

export function isExcluded(path: string, excludePaths: readonly string[]): boolean {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "")
  return excludePaths.some((excluded) => normalized === excluded || normalized.startsWith(`${excluded}/`))
}
