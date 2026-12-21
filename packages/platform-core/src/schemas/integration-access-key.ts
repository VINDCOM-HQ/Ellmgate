import z from "zod"

export namespace IntegrationAccessKey {
  export const MAX_ROLE_IDS = 50
  export const ClientExecutionRule = z.strictObject({
    tool: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    operation: z.enum(["command", "script", "program", "action"]),
    path: z.string().max(128).regex(/^[a-zA-Z0-9_-]{1,64}(?:\.[a-zA-Z0-9_-]{1,64}){0,5}$/),
    value: z.string().max(64).regex(/^[a-zA-Z0-9_+.-]*$/),
  }).refine((rule) => (rule.operation === "action" || rule.operation === "program") === (rule.value !== ""), {
    message: "Only a program or action requires an exact name.",
  })
  export type ClientExecutionRule = z.infer<typeof ClientExecutionRule>
  export const ClientExecutionRules = z.array(ClientExecutionRule).max(32).refine(
    (rules) => new Set(rules.map((rule) => JSON.stringify(rule))).size === rules.length,
    "Remove duplicate execution rules.",
  )
  export type ClientExecutionRules = z.infer<typeof ClientExecutionRules>
  const modelRef = z
    .string()
    .regex(/^[a-z0-9_-]+:[^:,\u0000-\u001f\u007f]+$/, "expected provider_id:model_id")
    .max(400)

  export const AssignedUserSummary = z
    .object({
      id: z.string().uuid(),
      email: z.string(),
      displayName: z.string(),
    })
    .meta({ ref: "IntegrationAccessKeyAssignedUser" })

  export type AssignedUserSummary = z.infer<typeof AssignedUserSummary>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      actingUserId: z.string().uuid(),
      assignedUserId: z.string().uuid().nullable(),
      serviceAccountId: z.string().uuid().optional(),
      approvalId: z.string().uuid().optional(),
      assignedUser: AssignedUserSummary.nullable().optional(),
      agentRegistrationId: z.string().uuid().nullable(),
      label: z.string().min(1).max(255),
      roleIds: z.array(z.string().uuid()).min(1),
      allowedModelIds: z.array(modelRef),
      expiresAt: z.string().datetime().nullable(),
      revoked: z.boolean(),
      ipAllowlist: z.array(z.string().max(64)),
      rateLimitRpm: z.number().int().min(1).max(10_000).nullable(),
      createdBy: z.string().uuid(),
      createdByEmail: z.string().max(320).nullable(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
      rotatedAt: z.string().datetime().nullable(),
      previousTokenExpiresAt: z.string().datetime().nullable(),
      selfRotationEnabled: z.boolean(),
      rotationIntervalHours: z.number().int().min(24).max(8760).nullable(),
      mcpServerNames: z.array(z.string()),
      allowClientDeclaredTools: z.boolean(),
      clientExecutionRules: ClientExecutionRules,
      clientToolPolicyConfigured: z.boolean().optional(),
      plantCanaryTokens: z.boolean(),
    })
    .meta({ ref: "IntegrationAccessKey" })

  export type Info = z.infer<typeof Info>

  const mcpServerName = z.string().min(1).max(128)
  const mcpServerNames = z.array(mcpServerName).max(25)

  export const Create = z
    .object({
      label: z.string().min(1).max(255),
      assignedUserId: z.string().uuid().nullable().default(null),
      serviceAccountId: z.string().uuid().optional(),
      roleIds: z.array(z.string().uuid()).min(1).max(MAX_ROLE_IDS),
      allowedModelIds: z.array(modelRef).default([]),
      expiresInHours: z.number().int().min(1).nullable().default(null),
      ipAllowlist: z.array(z.string().max(64)).default([]),
      rateLimitRpm: z.number().int().min(1).max(10_000).nullable().default(null),
      selfRotationEnabled: z.boolean().default(false),
      rotationIntervalHours: z.number().int().min(24).max(8760).nullable().default(null),
      mcpServerNames: mcpServerNames.default([]),
      allowClientDeclaredTools: z.boolean().default(true),
      clientExecutionRules: ClientExecutionRules.default([]),
      plantCanaryTokens: z.boolean().optional(),
    })
    .meta({ ref: "IntegrationAccessKeyCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = z
    .object({
      label: z.string().min(1).max(255).optional(),
      assignedUserId: z.string().uuid().optional(),
      roleIds: z.array(z.string().uuid()).min(1).max(MAX_ROLE_IDS).optional(),
      allowedModelIds: z.array(modelRef).optional(),
      expiresInHours: z.number().int().min(1).nullable().optional(),
      ipAllowlist: z.array(z.string().max(64)).optional(),
      rateLimitRpm: z.number().int().min(1).max(10_000).nullable().optional(),
      selfRotationEnabled: z.boolean().optional(),
      rotationIntervalHours: z.number().int().min(24).max(8760).nullable().optional(),
      mcpServerNames: mcpServerNames.optional(),
      allowClientDeclaredTools: z.boolean().optional(),
      clientExecutionRules: ClientExecutionRules.optional(),
      plantCanaryTokens: z.boolean().optional(),
    })
    .meta({ ref: "IntegrationAccessKeyUpdate" })

  export type Update = z.infer<typeof Update>

  export const Rotate = z.object({
    overlapSeconds: z.number().int().min(0).max(86_400).default(0),
  })

  export type Rotate = z.infer<typeof Rotate>

  export const RotateResponse = Info.extend({
    plaintextToken: z.string().min(1),
  }).meta({ ref: "IntegrationAccessKeyRotateResponse" })

  export type RotateResponse = z.infer<typeof RotateResponse>

  export const ValidateRequest = z
    .strictObject({
      tokenHash: z.string().length(64),
    })
    .meta({ ref: "IntegrationAccessKeyValidateRequest" })

  export type ValidateRequest = z.infer<typeof ValidateRequest>

  export const ValidateResponse = z
    .strictObject({
      keyId: z.string().uuid(),
      tenantId: z.string().uuid(),
      actingUserId: z.string().uuid(),
      agentRegistrationId: z.string().uuid().nullable(),
      roleIds: z.array(z.string().uuid()),
      label: z.string(),
      allowedModelIds: z.array(modelRef),
      rateLimitRpm: z.number().int().nullable(),
      ipAllowlist: z.array(z.string()),
      mcpServerNames: z.array(z.string()),
      allowClientDeclaredTools: z.boolean(),
      clientExecutionRules: ClientExecutionRules.optional(),
      plantCanaryTokens: z.boolean(),
    })
    .meta({ ref: "IntegrationAccessKeyValidateResponse" })

  export type ValidateResponse = z.infer<typeof ValidateResponse>
}
