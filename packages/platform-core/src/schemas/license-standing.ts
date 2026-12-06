import { z } from "zod"

export namespace LicenseStanding {
  export const TierValues = ["community", "enterprise"] as const
  export type Tier = (typeof TierValues)[number]
  export const TierSchema = z.enum(TierValues)

  export const StatusValues = ["active", "suspended", "expired", "revoked", "grace_period"] as const
  export type Status = (typeof StatusValues)[number]
  export const StatusSchema = z.enum(StatusValues)
}
