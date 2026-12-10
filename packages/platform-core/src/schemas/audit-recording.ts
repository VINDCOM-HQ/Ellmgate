import z from "zod"

export namespace AuditRecording {
  export const DESTINATIONS = ["both", "os_log", "console"] as const
  export const Destination = z.enum(DESTINATIONS)
  export type Destination = z.infer<typeof Destination>

  export const DEFAULT_DESTINATION: Destination = "both"

  export const DETAILS = ["decisions", "full"] as const
  export const Detail = z.enum(DETAILS)
  export type Detail = z.infer<typeof Detail>

  export const Managed = z.strictObject({
    detail: Detail,
    destination: Destination.optional(),
  })
  export type Managed = z.infer<typeof Managed>

  export const MAX_OVERRIDES = 500

  export const GroupId = z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase())

  export const Override = z.strictObject({
    groupId: GroupId,
    destination: Destination,
  })
  export type Override = z.infer<typeof Override>

  export const DestinationPolicy = z
    .strictObject({
      default: Destination,
      overrides: z.array(Override).max(MAX_OVERRIDES),
    })
    .superRefine((policy, context) => {
      const seen = new Set<string>()
      policy.overrides.forEach((override, index) => {
        if (seen.has(override.groupId)) {
          context.addIssue({
            code: "custom",
            path: ["overrides", index, "groupId"],
            message: "Each device group may have one override",
          })
        }
        seen.add(override.groupId)
      })
    })
  export type DestinationPolicy = z.infer<typeof DestinationPolicy>

  export const DEFAULT_POLICY: DestinationPolicy = { default: DEFAULT_DESTINATION, overrides: [] }

  export function detailFor(fullDetailLicensed: boolean): Detail {
    return fullDetailLicensed ? "full" : "decisions"
  }

  export function resolveDestination(policy: DestinationPolicy, groupId: string | null): Destination {
    if (groupId === null) return policy.default
    const key = groupId.toLowerCase()
    return policy.overrides.find((override) => override.groupId === key)?.destination ?? policy.default
  }
}
