import z from "zod"
import { RoutingRule } from "./routing-rule"
import { AgentHarness } from "./agent-harness"

export namespace AgentPersona {
  export const Permission = z.record(z.string(), z.union([z.string(), z.record(z.string(), z.string())])).default({})

  export type Permission = z.infer<typeof Permission>

  export const ModelStrategy = z.enum(["inherit", "user_choice", "fixed", "routed"]).default("inherit")
  export type ModelStrategy = z.infer<typeof ModelStrategy>

  export const Specialty = z.string().max(128)

  export const Harness = AgentHarness.Definition
  export const Availability = AgentHarness.Availability

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: z.string().min(1).max(128),
      description: z.string().max(1024).optional(),
      specialty: Specialty.optional(),
      mode: z.enum(["primary", "subagent", "all"]),
      prompt: z.string().min(1),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      hidden: z.boolean().default(false),
      modelStrategy: ModelStrategy,
      model: RoutingRule.ModelRef.optional(),
      routingRules: RoutingRule.Managed,
      permission: Permission,
      harness: Harness.optional(),
      availability: Availability.optional(),
      enabled: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "AgentPersona" })

  export type Info = z.infer<typeof Info>

  export const Create = z
    .object({
      name: z.string().min(1).max(128),
      description: z.string().max(1024).optional(),
      specialty: Specialty.optional(),
      mode: z.enum(["primary", "subagent", "all"]),
      prompt: z.string().min(1),
      color: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      hidden: z.boolean().default(false),
      modelStrategy: ModelStrategy,
      model: RoutingRule.ModelRef.optional(),
      routingRules: RoutingRule.Managed,
      permission: Permission,
      harness: Harness.optional(),
      availability: Availability.optional(),
      enabled: z.boolean().default(true),
    })
    .meta({ ref: "AgentPersonaCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = Create.partial().meta({ ref: "AgentPersonaUpdate" })
  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      name: z.string(),
      description: z.string().optional(),
      specialty: z.string().optional(),
      mode: z.enum(["primary", "subagent", "all"]),
      prompt: z.string(),
      color: z.string().optional(),
      hidden: z.boolean().optional(),
      modelStrategy: ModelStrategy,
      model: RoutingRule.ModelRef.optional(),
      routingRules: RoutingRule.Managed,
      permission: Permission,
      managed: z.literal(true),
    })
    .meta({ ref: "ManagedAgentPersona" })

  export type Managed = z.infer<typeof Managed>

  export function toManaged(persona: Info): Managed {
    return {
      name: persona.name,
      description: persona.description,
      specialty: persona.specialty,
      mode: persona.mode,
      prompt: persona.prompt,
      color: persona.color,
      hidden: persona.hidden,
      modelStrategy: persona.modelStrategy,
      model: persona.model,
      routingRules: persona.routingRules,
      permission: persona.permission,
      managed: true,
    }
  }
}
