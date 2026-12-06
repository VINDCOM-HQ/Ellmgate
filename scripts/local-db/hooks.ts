import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadEditions } from "../community/editions"
import type { DatabaseTarget } from "./config"

export const LOCAL_DB_HOOK_FILE = join("scripts", "local-db-setup.ts")

export type LocalDbHookContext = {
  readonly adminUrl: string
  readonly consoleTarget: DatabaseTarget
  readonly gatewayTarget: DatabaseTarget
  readonly gatewayEnv: Readonly<Record<string, string>>
}

export type LocalDbHook = {
  readonly setupLocalDb: (context: LocalDbHookContext) => Promise<void>
}

export function isUnderEnterpriseRoot(entryPath: string, enterpriseRoot: string): boolean {
  return entryPath.startsWith(`${enterpriseRoot}/`)
}

export function localDbHookPaths(repoRoot: string): string[] {
  if (!existsSync(join(repoRoot, "editions.json"))) return []
  const editions = loadEditions(repoRoot)
  return editions.enterprise
    .filter((entry) => isUnderEnterpriseRoot(entry.path, editions.enterpriseRoot))
    .map((entry) => join(repoRoot, entry.path, LOCAL_DB_HOOK_FILE))
    .filter((path) => existsSync(path))
}

function isLocalDbHook(value: unknown): value is LocalDbHook {
  return (
    typeof value === "object" && value !== null && "setupLocalDb" in value && typeof value.setupLocalDb === "function"
  )
}

export async function loadLocalDbHooks(repoRoot: string): Promise<LocalDbHook[]> {
  const modules: unknown[] = await Promise.all(localDbHookPaths(repoRoot).map((path) => import(path)))
  return modules.map((mod, index) => {
    if (!isLocalDbHook(mod)) throw new Error(`local database hook ${index + 1} does not export setupLocalDb`)
    return mod
  })
}
