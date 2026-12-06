import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

export const LEGACY_ADMIN_PERMISSION: readonly RegExp[] = [
  /require(?:Role|RoleForAction|Permission|AnyPermission)\([^)]*"admin"/,
  /requireEnterprisePage\([^)]*\["admin"\]/,
  /\b(?:flags|permissionFlags|perms\.flags|permissions)\??\.admin\b/,
  /\)\.admin\s*===/,
  /\badmin:\s*true\b/,
  /permission:\s*"admin"/,
  /PERMISSION\s*=\s*"admin"/,
  /->>?\s*'admin'/,
  /"admin":\s*true/,
]

const TEST_FILE = /\.test(?:-support|-fixture)?\.ts$|\.test\.ts$/

function sources(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "node_modules" ? [] : sources(path)
    return /\.(?:ts|svelte)$/.test(name) && !TEST_FILE.test(name) ? [path] : []
  })
}

export function legacyAdminPermissionUses(repoRoot: string, dirs: readonly string[]): string[] {
  return dirs
    .flatMap((dir) => sources(join(repoRoot, dir)))
    .flatMap((path) => {
      const text = readFileSync(path, "utf8")
      return LEGACY_ADMIN_PERMISSION.filter((pattern) => pattern.test(text)).map(
        (pattern) => `${relative(repoRoot, path).replaceAll("\\", "/")} ${pattern.source}`,
      )
    })
}
