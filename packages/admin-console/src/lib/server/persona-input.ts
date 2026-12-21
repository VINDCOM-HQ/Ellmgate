import { z } from "zod"
import { RoutingRule } from "@vindcom/platform-core/schemas/routing-rule"
import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { PersonaPermissionInput } from "#lib/server/persona-permission.ts"

export namespace PersonaInput {
  const Name = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "Name must be lowercase letters, digits, and hyphens only")
  const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
  const Mode = z.enum(["primary", "subagent", "all"])
  const Strategy = AgentPersona.ModelStrategy.unwrap()

  export const Harness = AgentPersona.Harness.superRefine((harness, context) => {
    for (const index of AgentHarness.mismatchedDigests(harness)) {
      context.addIssue({
        code: "custom",
        path: ["checkScripts", index, "digest"],
        message: "The digest is not the SHA-256 of the script content",
      })
    }
  })

  const Rule = z.strictObject({
    conditions: z.array(RoutingRule.Condition).min(1),
    model: RoutingRule.ModelRef,
    priority: z.number().int().min(0).default(0),
    label: z.string().max(128).optional(),
  })

  export const Create = z
    .strictObject({
      name: Name,
      description: z.string().max(1024).optional(),
      specialty: z.string().max(128).optional(),
      mode: Mode.default("subagent"),
      prompt: z.string().min(1),
      color: Color.optional(),
      hidden: z.boolean().default(false),
      modelStrategy: Strategy.default("inherit"),
      model: RoutingRule.ModelRef.nullable().optional(),
      routingRules: z.array(Rule).default([]),
      permission: PersonaPermissionInput.default({}),
      harness: Harness.optional(),
      availability: AgentPersona.Availability.optional(),
      enabled: z.boolean().default(true),
    })
    .refine((data) => data.modelStrategy !== "fixed" || Boolean(data.model), {
      message: "Model is required when model strategy is 'fixed'",
      path: ["model"],
    })
    .refine((data) => data.modelStrategy !== "routed" || data.routingRules.length > 0, {
      message: "At least one routing rule is required when model strategy is 'routed'",
      path: ["routingRules"],
    })
  export type Create = z.infer<typeof Create>

  export const Update = z
    .strictObject({
      name: Name,
      description: z.string().max(1024).optional(),
      specialty: z.string().max(128).optional(),
      mode: Mode,
      prompt: z.string().min(1),
      color: Color.nullable(),
      hidden: z.boolean(),
      modelStrategy: Strategy,
      model: RoutingRule.ModelRef.nullable(),
      routingRules: z.array(Rule),
      permission: PersonaPermissionInput,
      harness: Harness.nullable(),
      availability: AgentPersona.Availability.nullable(),
      enabled: z.boolean(),
    })
    .partial()
  export type Update = z.infer<typeof Update>
}
