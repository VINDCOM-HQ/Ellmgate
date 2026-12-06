import { ProductVersion } from "@ellmgate-ai/script"

export function toRepoPath(absolute: string, root: string): string {
  const normalised = absolute.replaceAll("\\", "/")
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "")
  return normalised.startsWith(`${base}/`) ? normalised.slice(base.length + 1) : normalised
}

export function releasedManifestPaths(list: ProductVersion.Manifests): ReadonlySet<string> {
  return new Set(list.manifests.map((entry) => entry.path))
}

export function isReleasedManifest(repoPath: string, released: ReadonlySet<string>): boolean {
  return released.has(repoPath)
}

export function assertReleaseVersion(version: string): string {
  const parsed = ProductVersion.Version.safeParse(version)
  if (!parsed.success) throw new Error(`refusing to publish malformed version ${JSON.stringify(version)}`)
  return parsed.data
}

export function rewriteManifestVersion(text: string, version: string): string {
  const safe = assertReleaseVersion(version)
  return text.replace(/^ {2}"version": "[^"\n]*"/m, `  "version": "${safe}"`)
}

export function rewriteLockfileWorkspaceVersions(text: string, version: string, released: ReadonlySet<string>): string {
  const safe = assertReleaseVersion(version)
  return text.replaceAll(
    /("(?<path>[^"\n]+)": \{\n\s+"name": "[^"\n]+",\n\s+"version": ")[^"\n]+(")/g,
    (match: string, head: string, path: string, tail: string) =>
      path === "" || !isReleasedManifest(`${path}/package.json`, released) ? match : `${head}${safe}${tail}`,
  )
}
