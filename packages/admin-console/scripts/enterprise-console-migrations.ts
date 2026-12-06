import { access } from "node:fs/promises"
import { join } from "node:path"
import { resolveMigrationsDir, type MigrationChain } from "./run-migrations"

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function monorepoEnterpriseConsoleMigrationsDir(appRoot: string): string {
  return join(appRoot, "../../ee/admin-console-enterprise/migrations")
}

function bundledEnterpriseConsoleMigrationsDir(appRoot: string): string {
  return join(appRoot, "enterprise-migrations")
}

export async function findEnterpriseConsoleMigrationsDir(appRoot: string): Promise<string | null> {
  for (const candidate of [
    monorepoEnterpriseConsoleMigrationsDir(appRoot),
    bundledEnterpriseConsoleMigrationsDir(appRoot),
  ]) {
    if (await pathExists(candidate)) return candidate
  }
  return null
}

export function communityConsoleMigrationChain(appRoot: string): MigrationChain {
  return { name: "community", dir: resolveMigrationsDir(appRoot) }
}

export async function consoleMigrationChains(appRoot: string): Promise<MigrationChain[]> {
  const community = communityConsoleMigrationChain(appRoot)
  const enterpriseDir = await findEnterpriseConsoleMigrationsDir(appRoot)
  if (!enterpriseDir) return [community]
  return [community, { name: "enterprise", dir: enterpriseDir }]
}
