import z from "zod"
import { PolicyCapabilities } from "./policy-capabilities"
import { PolicyControlContract } from "./policy-control-contract"

export namespace PolicyBlock {
  export const MODES = PolicyControlContract.ON_BLOCK
  export const Mode = PolicyControlContract.OnBlock
  export type Mode = PolicyControlContract.OnBlock

  export const ON_BLOCK = ["inherit", ...MODES] as const
  export const OnBlock = z.enum(ON_BLOCK)
  export type OnBlock = z.infer<typeof OnBlock>

  const CONTRACT = PolicyCapabilities.POLICY_BLOCK

  export const TURN_LIMIT = CONTRACT.perTurnLimit
  export const SESSION_LIMIT = CONTRACT.perSessionLimit

  export const Settings = z.strictObject({
    default: Mode,
    allowPolicyOverride: z.boolean(),
    perTurnLimit: z.number().int().min(TURN_LIMIT.min).max(TURN_LIMIT.max),
    perSessionLimit: z.number().int().min(SESSION_LIMIT.min).max(SESSION_LIMIT.max),
  })
  export type Settings = z.infer<typeof Settings>

  export const Managed = Settings
  export type Managed = Settings

  export const Update = Settings.partial().refine((update) => Object.keys(update).length > 0, {
    message: "No policy block settings to update",
  })
  export type Update = z.infer<typeof Update>

  export const DEFAULTS: Settings = Object.freeze({
    default: CONTRACT.default,
    allowPolicyOverride: false,
    perTurnLimit: TURN_LIMIT.default,
    perSessionLimit: SESSION_LIMIT.default,
  })

  const SEVERITY: Readonly<Record<OnBlock, number>> = { continue: 0, inherit: 1, end_turn: 2 }

  export function strictestOnBlock(first: OnBlock, second: OnBlock): OnBlock {
    return SEVERITY[second] > SEVERITY[first] ? second : first
  }

  export function deliveredOnBlock(settings: Settings, chosen: OnBlock): Mode | undefined {
    if (!settings.allowPolicyOverride || chosen === "inherit") return undefined
    return chosen
  }

  export function effectiveOnBlock(settings: Settings, chosen: OnBlock): Mode {
    return deliveredOnBlock(settings, chosen) ?? settings.default
  }

  export function changedFields(before: Settings, after: Settings): (keyof Settings)[] {
    return (Object.keys(DEFAULTS) as (keyof Settings)[]).filter((key) => before[key] !== after[key])
  }
}
