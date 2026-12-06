import z from "zod"

export namespace LicenseBlockedReason {
  export const Schema = z.enum(["license_not_activated", "license_expired", "license_suspended", "license_revoked"])
  export type Code = z.infer<typeof Schema>

  export function forStatus(status: string): Code {
    switch (status) {
      case "expired":
        return "license_expired"
      case "suspended":
        return "license_suspended"
      case "revoked":
        return "license_revoked"
      default:
        return "license_not_activated"
    }
  }
}
