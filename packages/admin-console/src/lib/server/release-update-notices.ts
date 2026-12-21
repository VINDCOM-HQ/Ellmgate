import { ProductVersion } from "@vindcom/platform-core/version/product-version"
import { versionsInReleaseCatalog, type ReleaseCatalog, type ReleaseVersions } from "@vindcom/platform-core/version/release-catalog"
import { resolveAdminConsoleVersion } from "./activation-console-version"
import type { UpdateNotice } from "#lib/update-notice.ts"

type ServerComponent = Exclude<UpdateNotice["component"], "tui">
type Dismissal = { readonly component: string; readonly version: string }

const SERVER_COMPONENTS = [
  ["admin-console", "admin_console"],
  ["gateway", "gateway"],
  ["web-ui", "web_ui"],
] as const

export type InstalledServerVersions = Readonly<Record<ServerComponent, string | undefined>>

export function installedServerVersions(): InstalledServerVersions {
  return {
    admin_console: resolveAdminConsoleVersion(),
    gateway: process.env.GATEWAY_INSTALLED_VERSION,
    web_ui: process.env.WEB_UI_INSTALLED_VERSION,
  }
}

export function releaseVersionUpdateNotices(
  versions: ReleaseVersions,
  installedVersions: InstalledServerVersions,
  dismissedEntries: readonly Dismissal[],
): UpdateNotice[] {
  const dismissed = new Set(dismissedEntries.map(({ component, version }) => [component, version].join(":")))
  return SERVER_COMPONENTS.flatMap(([key, component]) => {
    const version = versions[key]
    if (!version || dismissed.has([component, version].join(":"))) return []

    const installed = ProductVersion.Version.safeParse(installedVersions[component])
    if (installed.success && ProductVersion.compare(installed.data, version) >= 0) return []
    return [{
      component,
      currentVersion: installed.success ? installed.data : null,
      latestVersion: version,
      releaseUrl: "",
    }]
  })
}

export function releaseUpdateNotices(
  catalog: ReleaseCatalog,
  installedVersions: InstalledServerVersions,
  dismissedEntries: readonly Dismissal[],
): UpdateNotice[] {
  return releaseVersionUpdateNotices(versionsInReleaseCatalog(catalog), installedVersions, dismissedEntries)
}
