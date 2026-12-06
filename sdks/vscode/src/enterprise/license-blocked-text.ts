import type { LicenseBlockedCode } from "../panel/protocol"

export function licenseBlockedText(reason: LicenseBlockedCode): string {
  switch (reason) {
    case "license_not_activated":
      return "This deployment is not activated. An administrator must activate a licence in the Admin Console."
    case "license_expired":
      return "This deployment's licence has expired. An administrator must renew it in the Admin Console."
    case "license_suspended":
      return "This deployment's licence is suspended. Contact your administrator."
    case "license_revoked":
      return "This deployment's licence was revoked. Contact your administrator."
  }
}

export function licenseBlockedLabel(reason: LicenseBlockedCode): string {
  switch (reason) {
    case "license_not_activated":
      return "Not activated"
    case "license_expired":
      return "Expired"
    case "license_suspended":
      return "Suspended"
    case "license_revoked":
      return "Revoked"
  }
}
