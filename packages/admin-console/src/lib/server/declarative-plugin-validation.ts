import { parseManifest } from "@vindcom/platform-core/plugins/declarative/index"

export function validateDeclarativePluginIdentity(recordName: string, manifest: Record<string, unknown>): string[] {
  const result = parseManifest(manifest)
  if (!result.ok || !result.manifest) return result.errors
  if (result.manifest.name !== recordName) {
    return [`Manifest name must match plugin name "${recordName}"`]
  }
  return []
}

export type DeclarativePluginIdentityRow = { name: string; manifest: unknown }

export function selectDeclarativePluginsByIdentity<T extends DeclarativePluginIdentityRow>(
  rows: T[],
  names: string[],
): T[] {
  const wanted = new Set(names)
  const selected = rows.filter((row) => {
    const manifestName = (row.manifest as { name?: unknown } | null)?.name
    return wanted.has(row.name) || (typeof manifestName === "string" && wanted.has(manifestName))
  })

  for (const requestedName of wanted) {
    const matches = selected.filter((row) => {
      const manifestName = (row.manifest as { name?: unknown } | null)?.name
      return row.name === requestedName || manifestName === requestedName
    })
    if (matches.length > 1) {
      throw new Error(
        `Declarative plugin identity "${requestedName}" is ambiguous; rename the conflicting admin records`,
      )
    }
  }

  return selected
}
