import z from "zod"
import data from "./policy-tool-defaults.json"

export namespace PolicyToolDefaults {
  export const KINDS = ["web_search", "web_fetch", "task", "mcp", "plugin"] as const
  export const Kind = z.enum(KINDS)
  export type Kind = z.infer<typeof Kind>

  export const EFFECTS = ["read", "unknown", "change", "forced"] as const
  export const Effect = z.enum(EFFECTS)
  export type Effect = z.infer<typeof Effect>

  export const Action = z.enum(["allow", "ask", "ask_every_time", "deny"])
  export type Action = z.infer<typeof Action>

  const Entry = z.strictObject({
    kind: Kind,
    effect: z.union([Effect, z.literal("any")]),
    action: Action,
    note: z.string().min(1),
  })
  export type Entry = z.infer<typeof Entry>

  const Contract = z.strictObject({
    version: z.number().int().min(1),
    description: z.string().min(1),
    defaults: z.array(Entry).min(1),
  })

  const contract = Contract.parse(data)

  export const DEFAULTS: readonly Entry[] = contract.defaults

  export function entryFor(kind: Kind, effect: Effect): Entry | undefined {
    return (
      DEFAULTS.find((entry) => entry.kind === kind && entry.effect === effect) ??
      DEFAULTS.find((entry) => entry.kind === kind && entry.effect === "any")
    )
  }

  export function defaultAction(kind: Kind, effect: Effect): Action | undefined {
    return entryFor(kind, effect)?.action
  }
}
