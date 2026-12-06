export const ENTERPRISE_EDITION_MESSAGE =
  "This feature requires the Enterprise edition of Ellmgate. Install and activate the Enterprise edition to use it."

export const LICENSE_REQUIRED_CODE = "license_required"

export const LicenseRequirement = { edition: "edition", feature: "feature" } as const

export type LicenseRequirement = (typeof LicenseRequirement)[keyof typeof LicenseRequirement]

export const ENTERPRISE_EDITION_TITLE = "Enterprise edition required"
