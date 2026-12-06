#!/usr/bin/env bun

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { loadEditions } from "./community/editions"

type PlaywrightPackage = { readonly name: string; readonly cwd: string }

const repoRoot = join(import.meta.dir, "..")

const COMMUNITY_PACKAGES: readonly PlaywrightPackage[] = [
  { name: "admin-console", cwd: "packages/admin-console" },
  { name: "desktop-ui", cwd: "packages/desktop/ui" },
]

function hasPlaywrightList(root: string, cwd: string): boolean {
  const manifest = join(root, cwd, "package.json")
  if (!existsSync(join(root, cwd, "playwright.config.ts")) || !existsSync(manifest)) return false
  const parsed: unknown = JSON.parse(readFileSync(manifest, "utf8"))
  if (typeof parsed !== "object" || parsed === null || !("scripts" in parsed)) return false
  const scripts = parsed.scripts
  return typeof scripts === "object" && scripts !== null && "test:e2e:list" in scripts
}

export function enterprisePlaywrightPackages(root: string): PlaywrightPackage[] {
  if (!existsSync(join(root, "editions.json"))) return []
  return loadEditions(root)
    .enterprise.filter((entry) => hasPlaywrightList(root, entry.path))
    .map((entry) => ({ name: entry.id, cwd: entry.path }))
}

async function listPackage(pkg: PlaywrightPackage): Promise<boolean> {
  process.stdout.write(`\n=== ${pkg.name} (playwright --list) ===\n`)
  const proc = Bun.spawn(["bun", "run", "test:e2e:list"], {
    cwd: join(repoRoot, pkg.cwd),
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  })
  return (await proc.exited) === 0
}

if (import.meta.main) {
  const packages = [...COMMUNITY_PACKAGES, ...enterprisePlaywrightPackages(repoRoot)]
  const results: boolean[] = []
  for (const pkg of packages) {
    results.push(await listPackage(pkg))
  }
  if (results.includes(false)) process.exit(1)
}
