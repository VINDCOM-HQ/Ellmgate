import z from "zod"

export namespace EffortPolicy {
  export const LEVELS = ["off", "low", "medium", "high", "max"] as const
  export type Level = (typeof LEVELS)[number]

  export const Managed = z
    .object({
      maxEffort: z.enum(LEVELS).default("max"),
      defaultEffort: z.enum(["auto", ...LEVELS]).default("auto"),
      allowAuto: z.boolean().default(true),
    })
    .meta({ ref: "EffortPolicyManaged" })

  export type Managed = z.infer<typeof Managed>

  export function levelIndex(level: Level | string): number {
    const idx = LEVELS.indexOf(level as Level)
    return idx >= 0 ? idx : LEVELS.length - 1
  }

  export function merge(policies: readonly Managed[]): Managed {
    if (policies.length === 0) {
      return { maxEffort: "max", defaultEffort: "auto", allowAuto: true }
    }

    let minMaxEffort = levelIndex("max")
    let defaultEffort: Managed["defaultEffort"] = "auto"
    let allowAuto = true
    let defaultSet = false

    for (const policy of policies) {
      const idx = levelIndex(policy.maxEffort)
      if (idx < minMaxEffort) minMaxEffort = idx

      if (!defaultSet && policy.defaultEffort) {
        defaultEffort = policy.defaultEffort
        defaultSet = true
      }

      if (!policy.allowAuto) allowAuto = false
    }

    return {
      maxEffort: LEVELS[minMaxEffort] ?? "max",
      defaultEffort,
      allowAuto,
    }
  }
}
