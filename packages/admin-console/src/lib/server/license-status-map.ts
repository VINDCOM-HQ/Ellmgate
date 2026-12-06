import { License } from "@vindcom/platform-core/schemas/license"

export function mapActivationServerStatus(status: License.Status): "active" | "expired" | "grace_period" | "suspended" {
  switch (status) {
    case "active":
      return "active"
    case "grace_period":
      return "grace_period"
    case "expired":
      return "expired"
    case "revoked":
    case "suspended":
      return "suspended"
    default:
      return "suspended"
  }
}
