import z from "zod"
import { PolicyRuleId } from "./policy-rule-id"

export namespace Policy {
  export const EDITABLE_ACTIONS = ["allow", "ask", "ask_every_time", "deny"] as const
  export const ACTIONS = [...EDITABLE_ACTIONS, "ask_allow_session"] as const
  export const Action = z.enum(ACTIONS)
  export type Action = z.infer<typeof Action>
  export type EditableAction = (typeof EDITABLE_ACTIONS)[number]

  export function normalised(action: Action): EditableAction {
    return action === "ask_allow_session" ? "ask" : action
  }

  export function remembersForSession(action: Action): boolean {
    return normalised(action) === "ask"
  }

  export function prompts(action: Action): boolean {
    const plain = normalised(action)
    return plain === "ask" || plain === "ask_every_time"
  }

  const SEVERITY: Readonly<Record<Action, number>> = {
    allow: 0,
    ask_allow_session: 1,
    ask: 2,
    ask_every_time: 3,
    deny: 4,
  }

  export function strictest(first: Action, second: Action): Action {
    return SEVERITY[second] > SEVERITY[first] ? second : first
  }

  export const IntentKind = z.enum(["delete", "write", "read", "network", "env"])
  export type IntentKind = z.infer<typeof IntentKind>

  export const Rule = z
    .object({
      ruleId: PolicyRuleId.Schema.optional(),
      permission: z.string(),
      pattern: z.string().default("*"),
      intent: IntentKind.optional(),
      pathPattern: z.string().optional(),
      recursive: z.boolean().optional(),
      force: z.boolean().optional(),
      urlPattern: z.string().optional(),
      envPattern: z.string().optional(),
      action: Action,
    })
    .meta({ ref: "PolicyRule" })

  export type Rule = z.infer<typeof Rule>

  export const Type = z.enum(["tool", "file", "directory", "model", "custom"])
  export type Type = z.infer<typeof Type>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: z.string().min(1).max(255),
      description: z.string().max(1000).optional(),
      type: Type,
      rules: z.array(Rule),
      roleIds: z.array(z.string().uuid()).default([]),
      userIds: z.array(z.string().uuid()).max(200).default([]),
      priority: z.number().int().default(0),
      enabled: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "Policy" })

  export type Info = z.infer<typeof Info>

  export const Create = Info.pick({
    name: true,
    description: true,
    type: true,
    rules: true,
    roleIds: true,
    userIds: true,
    priority: true,
    enabled: true,
  })
  export type Create = z.infer<typeof Create>

  export const Update = Create.partial()
  export type Update = z.infer<typeof Update>

  export function toRuleset(policies: readonly Info[]): Rule[] {
    return [...policies]
      .filter((p) => p.enabled)
      .sort((a, b) => a.priority - b.priority)
      .flatMap((p) => p.rules)
  }
}
