import z from "zod"

export namespace RoutingRule {
  export const ConditionType = z.enum([
    "message_length",
    "file_count",
    "keyword_match",
    "agent_mode",
    "complexity_score",
  ])
  export type ConditionType = z.infer<typeof ConditionType>

  export const Operator = z.enum(["lt", "lte", "gt", "gte", "eq", "matches"])
  export type Operator = z.infer<typeof Operator>

  export const ModelRef = z
    .strictObject({
      providerId: z.string().trim().min(1).max(128),
      modelId: z.string().trim().min(1).max(255),
    })
    .meta({ ref: "PersonaModelRef" })
  export type ModelRef = z.infer<typeof ModelRef>

  export const Condition = z
    .strictObject({
      type: ConditionType,
      operator: Operator,
      value: z.union([z.string(), z.number()]),
    })
    .meta({ ref: "RoutingCondition" })
  export type Condition = z.infer<typeof Condition>

  export const Info = z
    .strictObject({
      conditions: z.array(Condition).min(1),
      model: ModelRef,
      priority: z.number().int().min(0).default(0),
      label: z.string().max(128).optional(),
    })
    .meta({ ref: "RoutingRule" })
  export type Info = z.infer<typeof Info>

  export const Managed = z.array(Info).default([])
  export type Managed = z.infer<typeof Managed>
}
