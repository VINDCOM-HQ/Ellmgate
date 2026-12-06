import path from "node:path"
import { REPO_ROOT } from "@ellmgate-ai/script"
import { loadEditions } from "../../scripts/community/editions"

export type MsiEdition = "community" | "enterprise"

export type WixFragments = {
  readonly fragmentPaths: readonly string[]
  readonly componentGroupRefs: readonly string[]
}

export const COMMUNITY_FRAGMENT = "windows/ellmgate-installer.wxs"
export const COMMUNITY_COMPONENT_GROUP = "EllmgateInstallerActions"
export const ENTERPRISE_INSTALLER_ID = "desktop-installer"

function enterpriseInstallerDir(): string {
  const entry = loadEditions(REPO_ROOT).enterprise.find((candidate) => candidate.id === ENTERPRISE_INSTALLER_ID)
  return path.join(REPO_ROOT, entry?.path ?? path.join("missing-enterprise-entry", ENTERPRISE_INSTALLER_ID))
}

export const ENTERPRISE_INSTALLER_DIR = enterpriseInstallerDir()
export const ENTERPRISE_FRAGMENT = path.join(ENTERPRISE_INSTALLER_DIR, "windows/enterprise-installer.wxs")
export const ENTERPRISE_VALIDATOR = path.join(ENTERPRISE_INSTALLER_DIR, "validate-msi.ts")
export const ENTERPRISE_STAGER = path.join(ENTERPRISE_INSTALLER_DIR, "stage-msi.ts")
export const ENTERPRISE_COMPONENT_GROUP = "EllmgateEnterpriseInstallerActions"

export function msiEdition(requested: string | undefined, enterpriseInstalled: boolean): MsiEdition {
  const wanted = requested?.trim() ?? ""
  if (wanted === "") return enterpriseInstalled ? "enterprise" : "community"
  if (wanted !== "community" && wanted !== "enterprise") {
    throw new Error(`ELLMGATE_RELEASE_EDITION must be community or enterprise, not '${wanted}'`)
  }
  if (wanted === "enterprise" && !enterpriseInstalled) {
    throw new Error("ELLMGATE_RELEASE_EDITION is enterprise but the Enterprise installer fragment is not in this tree")
  }
  return wanted
}

export function wixFragments(edition: MsiEdition, enterpriseFragment: string = ENTERPRISE_FRAGMENT): WixFragments {
  return edition === "enterprise"
    ? {
        fragmentPaths: [COMMUNITY_FRAGMENT, enterpriseFragment],
        componentGroupRefs: [COMMUNITY_COMPONENT_GROUP, ENTERPRISE_COMPONENT_GROUP],
      }
    : { fragmentPaths: [COMMUNITY_FRAGMENT], componentGroupRefs: [COMMUNITY_COMPONENT_GROUP] }
}
