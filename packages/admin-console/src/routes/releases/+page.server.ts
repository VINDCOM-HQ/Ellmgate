import { error } from "@sveltejs/kit"
import { versionsInReleaseCatalog } from "@vindcom/platform-core/version/release-catalog"
import { ProductVersion } from "@vindcom/platform-core/version/product-version"
import { installedServerVersions } from "#lib/server/release-update-notices.ts"
import { loadOptionalEnterpriseReleaseCatalog } from "#lib/server/enterprise/loaders/release-catalog.ts"
import { readDeploymentReleaseCatalog, readPublicReleaseVersions } from "#lib/server/release-catalog-service.ts"
import { communityReleasePackageLinks } from "#lib/server/release-package-links.ts"
import { requirePagePermission } from "#lib/server/page-auth.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ parent, setHeaders }) => {
  setHeaders({ "Cache-Control": "private, no-store" })
  const { authenticated, tenantId, passwordChangeRequired, permissionFlags, licenseTier, licenseActivated } = await parent()
  if (!authenticated || !tenantId) error(401, "Sign in to view releases")
  if (passwordChangeRequired) error(403, "Password change required")
  requirePagePermission(permissionFlags, "manage_platform")

  const catalog = await readDeploymentReleaseCatalog(tenantId).catch(() => null)
  const packages = catalog ? communityReleasePackageLinks(catalog, process.env.GITHUB_REPO || undefined) : []
  const portal = licenseTier === "enterprise" && licenseActivated
    ? await loadOptionalEnterpriseReleaseCatalog().then((adapter) => adapter?.downloadsUrl?.() ?? null).catch(() => null)
    : null

  const versions = catalog ? versionsInReleaseCatalog(catalog) : readPublicReleaseVersions(tenantId)
  const installed = installedServerVersions()
  const installedVersion = (value?: string) => ProductVersion.Version.safeParse(value).data ?? null

  return {
    packages,
    versions,
    installedVersions: {
      "admin-console": installedVersion(installed.admin_console),
      gateway: installedVersion(installed.gateway),
      "web-ui": installedVersion(installed.web_ui),
    },
    portal,
    catalogAvailable: catalog !== null,
    serverImages: catalog?.artifacts.filter(({ target }) => target === "oci") ?? [],
  }
}
