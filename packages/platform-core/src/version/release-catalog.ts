import { z } from "zod"
import { ProductVersion } from "./product-version"

export const ReleaseEdition = z.enum(["community", "enterprise"])
export type ReleaseEdition = z.infer<typeof ReleaseEdition>

export const ReleaseChannel = z.enum(["stable", "beta"])
export type ReleaseChannel = z.infer<typeof ReleaseChannel>

export const ReleaseComponent = z.enum(["admin-console", "gateway", "web-ui", "os-package", "vscode"])
export type ReleaseComponent = z.infer<typeof ReleaseComponent>

const targets: Record<ReleaseComponent, readonly string[]> = {
  "admin-console": ["oci"],
  gateway: ["oci"],
  "web-ui": ["oci"],
  "os-package": ["windows-x64", "macos-universal", "linux-x64", "linux-arm64"],
  vscode: ["vsix"],
}

const ReleaseVersion = ProductVersion.Version.refine(
  (version) => !version.includes("+") && version.split("-")[0]?.split(".").every((part) => Number.isSafeInteger(Number(part))),
)

export const ReleaseVersions = z.strictObject({
  "admin-console": ReleaseVersion.nullable(),
  gateway: ReleaseVersion.nullable(),
  "web-ui": ReleaseVersion.nullable(),
  vscode: ReleaseVersion.nullable(),
  desktop: ReleaseVersion.nullable(),
  tui: ReleaseVersion.nullable(),
})
export type ReleaseVersions = z.infer<typeof ReleaseVersions>

const ClientVersions = ReleaseVersions.pick({ desktop: true, tui: true })

const ReleaseArtifact = z.strictObject({
  artifactId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/),
  component: ReleaseComponent,
  target: z.enum(["oci", "windows-x64", "macos-universal", "linux-x64", "linux-arm64", "vsix"]),
  version: ReleaseVersion,
  digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/).optional(),
}).refine((artifact) => {
  if (!targets[artifact.component].includes(artifact.target)) return false
  if (artifact.fileName === undefined) return true
  switch (artifact.target) {
    case "windows-x64": return artifact.fileName.endsWith(".msi")
    case "macos-universal": return artifact.fileName.endsWith(".pkg")
    case "linux-x64":
    case "linux-arm64": return /\.(deb|rpm)$/.test(artifact.fileName)
    case "vsix": return artifact.fileName.endsWith(".vsix")
    case "oci": return false
  }
})

function distinctPackageTargets(artifacts: readonly z.infer<typeof ReleaseArtifact>[], edition: ReleaseEdition): boolean {
  const targets = new Map<string, boolean>()
  const files = new Set<string>()
  for (const artifact of artifacts) {
    const target = artifact.component + "/" + artifact.target
    if (artifact.fileName === undefined) {
      if (targets.has(target)) return false
      targets.set(target, false)
      continue
    }
    const file = artifact.fileName.toLowerCase()
    if (edition !== "community" || targets.get(target) === false || files.has(file)) return false
    targets.set(target, true)
    files.add(file)
  }
  return true
}

export const ReleaseCatalog = z.strictObject({
  schemaVersion: z.literal(1),
  edition: ReleaseEdition,
  channel: ReleaseChannel,
  revision: z.number().int().positive(),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  artifacts: z.array(ReleaseArtifact).min(1).max(128),
  componentVersions: ClientVersions.optional(),
}).refine((catalog) => (
  catalog.issuedAt < catalog.expiresAt &&
  new Set(catalog.artifacts.map((artifact) => artifact.artifactId)).size === catalog.artifacts.length &&
  distinctPackageTargets(catalog.artifacts, catalog.edition) &&
  Object.values(catalog.componentVersions ?? {}).every((version) => version === null ||
    catalog.artifacts.some((artifact) => artifact.component === "os-package" && artifact.version === version)) &&
  (catalog.channel !== "stable" || catalog.artifacts.every((artifact) => ProductVersion.RELEASE_LINE.test(artifact.version)))
))

export type ReleaseCatalog = z.infer<typeof ReleaseCatalog>

export function versionsInReleaseCatalog(catalog: ReleaseCatalog): ReleaseVersions {
  const version = (component: ReleaseComponent) =>
    catalog.artifacts.find((artifact) => artifact.component === component)?.version ?? null

  return {
    "admin-console": version("admin-console"),
    gateway: version("gateway"),
    "web-ui": version("web-ui"),
    vscode: version("vscode"),
    desktop: catalog.componentVersions?.desktop ?? null,
    tui: catalog.componentVersions?.tui ?? null,
  }
}

export const MAX_SIGNED_RELEASE_CATALOG_BYTES = 96 * 1024

export function releaseCatalogIsCurrent(catalog: ReleaseCatalog, now: Date): boolean {
  const seconds = Math.floor(now.getTime() / 1000)
  return catalog.issuedAt <= seconds && catalog.expiresAt > seconds
}

export type EnterpriseReleaseCatalog = {
  readonly publicKeys: () => string | undefined
  readonly downloadsUrl?: () => string | null
  readonly fetchVersions?: (signal: AbortSignal) => Promise<Response | null>
  readonly fetch: (channel: ReleaseChannel, signal: AbortSignal) => Promise<Response | null>
}
