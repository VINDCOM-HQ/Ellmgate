import z from "zod"
import { ShadowAiCatalogue } from "../schemas/shadow-ai-catalogue"
import { ShadowAiSettings } from "../schemas/shadow-ai-settings"

export namespace ManagedConfigSections {
  const Count = z.number().int().nonnegative()
  const Rate = z.number()

  export const ModelRef = z.strictObject({ providerId: z.string().min(1), modelId: z.string().min(1) })

  export const Memory = z.strictObject({
    autoCompaction: z.boolean(),
    outputPruning: z.boolean(),
    compactionThresholdPercent: Count.nullable(),
    compactionModel: ModelRef.nullable(),
    localSessionRetentionDays: Count.nullable(),
  })
  export type Memory = z.infer<typeof Memory>

  export const MemoryPolicy = z.strictObject({
    enabled: z.boolean(),
    retentionDays: Count,
    maxFactsPerWorkspace: Count,
    disallowedHalls: z.array(z.string()),
    digestTokens: Count,
  })
  export type MemoryPolicy = z.infer<typeof MemoryPolicy>

  export const WebSearch = z.strictObject({
    mode: z.enum(["blocklist", "allowlist"]),
    blockedDomains: z.array(z.string()),
    allowedDomains: z.array(z.string()),
    blockedCategories: z.array(z.string()),
    categoryPack: z.strictObject({ version: z.string(), sha256: z.string() }).nullable(),
    threatFeedPack: z.strictObject({ sha256: z.string(), entryCount: Count, updatedAt: z.string() }).nullable(),
    enabled: z.boolean(),
    enforcement: z.enum(["enforce", "observe"]),
    recordSearchTerms: z.boolean(),
    allowLocalServices: z.boolean(),
  })
  export type WebSearch = z.infer<typeof WebSearch>

  export const UsageLimit = z.strictObject({
    name: z.string().optional(),
    limitType: z.enum(["tokens", "cost", "both"]),
    period: z.enum(["daily", "monthly"]),
    maxTokens: Count.optional(),
    maxCostMicroCents: Count.optional(),
    currentTokens: Count,
    currentCostMicroCents: Count,
    periodStartsAt: z.string(),
    periodEndsAt: z.string().optional(),
  })
  export type UsageLimit = z.infer<typeof UsageLimit>

  export const ModelRates = z.strictObject({
    inputPerMillion: Rate,
    outputPerMillion: Rate,
    cacheReadPerMillion: Rate,
    cacheWritePerMillion: Rate,
  })
  export type ModelRates = z.infer<typeof ModelRates>

  const DataAction = z.enum(["redact", "block", "audit"])

  export const Security = z.strictObject({
    enabled: z.boolean(),
    secretScanning: z.strictObject({ enabled: z.boolean(), action: DataAction }),
    injectionDetection: z.strictObject({
      enabled: z.boolean(),
      action: z.enum(["warn", "block", "audit"]),
      sensitivity: z.enum(["low", "medium", "high"]),
    }),
    canaryTokens: z.strictObject({ enabled: z.boolean() }),
    allowlist: z.array(z.string()),
    customPatterns: z.array(
      z.strictObject({
        name: z.string(),
        regex: z.string(),
        severity: z.enum(["low", "medium", "high", "critical"]),
        action: DataAction,
      }),
    ),
    termMasking: z.strictObject({
      enabled: z.boolean(),
      terms: z.array(z.strictObject({ term: z.string(), replacement: z.string(), caseSensitive: z.boolean() })),
    }),
    pciProtection: z.strictObject({ enabled: z.boolean(), action: DataAction, validateLuhn: z.boolean() }),
    piiProtection: z.strictObject({ enabled: z.boolean(), action: DataAction }),
    shadowAiDiscovery: ShadowAiSettings.Delivered,
    allowOpenTelemetryExport: z.boolean(),
    allowOperationalLogExport: z.boolean(),
    allowObservabilityContentAccess: z.boolean(),
    redactToolOutputSecrets: z.boolean(),
  })
  export type Security = z.infer<typeof Security>

  export const SandboxEntry = z.strictObject({
    scope: z.enum(["hostname", "group", "user"]),
    scopeId: z.string().min(1),
    spec: z.strictObject({
      mode: z.enum(["off", "workspace", "strict"]),
      allowNetwork: z.boolean(),
      allowHosts: z.array(z.string()),
      allowPaths: z.array(z.string()),
    }),
  })
  export type SandboxEntry = z.infer<typeof SandboxEntry>

  export const Sandbox = z.strictObject({ entries: z.array(SandboxEntry) })
  export type Sandbox = z.infer<typeof Sandbox>

  export const Advisor = z.strictObject({
    enabled: z.boolean(),
    sensitivity: z.enum(["strict", "balanced", "permissive"]),
    checkCategories: z.array(z.enum(["hallucinations", "logic_errors", "security_risks", "destructive_ops"])),
    safeCommandCategories: z.array(
      z.enum(["network_diagnostics", "system_info", "dev_tools", "file_inspection", "package_managers"]),
    ),
    model: z.string().nullable(),
    maxTokens: Count,
    highRiskTools: z.array(z.string()),
  })
  export type Advisor = z.infer<typeof Advisor>

  export const AgentsMd = z.strictObject({
    version: z.literal(1),
    name: z.string().min(1),
    sha256: z.string(),
    content: z.string().min(1),
  })
  export type AgentsMd = z.infer<typeof AgentsMd>

  export const SessionExports = z.strictObject({
    enabled: z.boolean(),
    maxBundleBytes: Count,
    defaultTtlDays: Count,
    maxTtlDays: Count,
    allowedPurposes: z.array(z.enum(["colleague", "support", "archive"])),
    audience: z.strictObject({
      users: z.boolean(),
      roles: z.boolean(),
      departments: z.boolean(),
      includeSubDepartments: z.boolean(),
    }),
    supportRoleIds: z.array(z.string()),
    includeReasoning: z.boolean(),
    toolOutput: z.enum(["truncated", "none"]),
    secretHandling: z.enum(["redact", "block"]),
    ownerCanDelete: z.boolean(),
    adminContentAccess: z.enum(["full", "support_and_hold_only"]),
  })
  export type SessionExports = z.infer<typeof SessionExports>

  export const NetworkProxy = z.strictObject({
    url: z.string().min(1),
    bypass: z.array(z.string()),
    credentials: z.strictObject({ username: z.string(), password: z.string() }).optional(),
    shareCredentialsWithTools: z.boolean().optional(),
    proxyResolvesNames: z.boolean().optional(),
  })
  export type NetworkProxy = z.infer<typeof NetworkProxy>

  export const EXTENSION_KEY_PATTERN = /^[a-z][A-Za-z0-9]{0,63}$/

  export const ExtensionSection = z.record(z.string(), z.unknown())
  export type ExtensionSection = z.infer<typeof ExtensionSection>

  export const Extensions = z
    .object({ shadowAiCatalogue: ShadowAiCatalogue.Catalogue.optional() })
    .catchall(ExtensionSection)
    .superRefine((extensions, context) => {
      Object.keys(extensions)
        .filter((key) => !EXTENSION_KEY_PATTERN.test(key))
        .forEach((key) =>
          context.addIssue({
            code: "custom",
            path: [key],
            message: "an extension section name must be a lower camel case word of at most 64 letters and digits",
          }),
        )
    })
  export type Extensions = z.infer<typeof Extensions>
  export type ExtensionKey = string
}
