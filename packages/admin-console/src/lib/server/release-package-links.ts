import type { ReleaseCatalog } from "@vindcom/platform-core/version/release-catalog"
import { DEFAULT_COMMUNITY_RELEASE_REPO, isCommunityReleaseRepository } from "./community-release-catalog"

const PACKAGE_LABELS: Partial<Record<ReleaseCatalog["artifacts"][number]["target"], string>> = {
  "windows-x64": "Windows x64",
  "macos-universal": "macOS universal",
  "linux-x64": "Linux x64",
  "linux-arm64": "Linux ARM64",
  vsix: "VS Code",
}

export function communityReleasePackageLinks(
  catalog: ReleaseCatalog,
  repo = DEFAULT_COMMUNITY_RELEASE_REPO,
) {
  if (catalog.edition !== "community" || !isCommunityReleaseRepository(repo)) return []
  return catalog.artifacts.flatMap(({ artifactId, fileName, target, version, digest }) => {
    const platform = PACKAGE_LABELS[target]
    if (!fileName || !platform) return []
    const href = "https://github.com/" + repo + "/releases/download/v" + encodeURIComponent(version) + "/" + encodeURIComponent(fileName)
    return [{ artifactId, platform, fileName, version, digest, href }]
  })
}
