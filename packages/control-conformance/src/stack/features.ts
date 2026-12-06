import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"

export const TEST_CLOCK_FEATURE = "test-clock"

function section(manifest: string, name: string): readonly string[] {
  const lines = manifest.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === `[${name}]`)
  if (start < 0) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^\s*\[/.test(line))
  return end < 0 ? rest : rest.slice(0, end)
}

export function featureTable(manifest: string): readonly string[] {
  return section(manifest, "features").flatMap((line) => {
    const match = /^\s*"?([A-Za-z0-9_-]+)"?\s*=/.exec(line)
    return match?.[1] === undefined ? [] : [match[1]]
  })
}

export function packageName(manifest: string): string | null {
  const names = section(manifest, "package").flatMap((line) => {
    const match = /^\s*name\s*=\s*"([^"]+)"/.exec(line)
    return match?.[1] === undefined ? [] : [match[1]]
  })
  return names[0] ?? null
}

function memberManifests(workspaceManifest: string): string[] {
  const root = dirname(workspaceManifest)
  const children = (dir: string) =>
    existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(dir, entry.name, "Cargo.toml"))
      : []
  return [...children(join(root, "crates")), ...children(root)].filter((path) => existsSync(path))
}

export function packageManifest(manifestPath: string, pkg: string | undefined): string {
  if (pkg === undefined || !existsSync(manifestPath)) return manifestPath
  if (packageName(readFileSync(manifestPath, "utf8")) === pkg) return manifestPath
  return memberManifests(manifestPath).find((path) => packageName(readFileSync(path, "utf8")) === pkg) ?? manifestPath
}

export function declaresFeature(manifestPath: string, feature: string): boolean {
  if (!existsSync(manifestPath)) return false
  return featureTable(readFileSync(manifestPath, "utf8")).includes(feature)
}

export function conformanceFeatures(manifestPath: string, configured: readonly string[], pkg?: string): string[] {
  const clock = declaresFeature(packageManifest(manifestPath, pkg), TEST_CLOCK_FEATURE) ? [TEST_CLOCK_FEATURE] : []
  return [...new Set([...configured, ...clock])]
}
