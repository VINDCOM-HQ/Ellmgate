import z from "zod"
import { ShadowAiCatalogue } from "./shadow-ai-catalogue"

export namespace ShadowAi {
  export const REPORT_SCHEMA_VERSION = 2
  export const MAX_FINDINGS = 500
  export const MAX_SERVED_MODELS = 32
  export const MAX_FLEET_VERSIONS = 20
  export const MAX_COUNT = 10_000

  export const Source = ShadowAiCatalogue.Source
  export type Source = ShadowAiCatalogue.Source

  export const ComponentId = z
    .string()
    .max(200)
    .regex(
      /^(custom\.)?(app|cli|server|ide|browser|model|sdk|agent|mcp|plugin|key)\.[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*(\/[A-Za-z0-9][A-Za-z0-9._:+@-]{0,99})?$/,
    )
  export type ComponentId = z.infer<typeof ComponentId>

  const Label = z
    .string()
    .min(1)
    .max(128)
    .regex(
      /^[^\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\\/]+(\/[^\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\\/]+)?$/,
    )
  const PlainText = z.string().regex(/^[^\u0000-\u001f\u007f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]*$/)
  const ShortLabel = z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9 ._:+()-]+$/)
  const Sha256 = z.string().regex(/^[a-f0-9]{64}$/)
  const Bytes = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

  export const ModelFormat = z.enum(["gguf", "safetensors", "onnx", "pytorch", "other"])
  export type ModelFormat = z.infer<typeof ModelFormat>

  export const ModelDetails = z.strictObject({
    format: ModelFormat,
    sizeBytes: Bytes.optional(),
    sha256: Sha256.optional(),
    quantisation: ShortLabel.optional(),
    licence: ShortLabel.optional(),
    architecture: ShortLabel.optional(),
    parameters: ShortLabel.optional(),
  })
  export type ModelDetails = z.infer<typeof ModelDetails>

  export const ServedModel = z.strictObject({
    name: Label,
    format: ModelFormat.optional(),
    sizeBytes: Bytes.optional(),
    sha256: Sha256.optional(),
    quantisation: ShortLabel.optional(),
    parameters: ShortLabel.optional(),
  })
  export type ServedModel = z.infer<typeof ServedModel>

  export const Ecosystem = z.enum(["npm", "pypi"])

  export const Exposure = z.enum(["loopback", "network"])
  export type Exposure = z.infer<typeof Exposure>

  export const Bypass = z.enum(["blocked", "allowed", "default", "unknown"])
  export type Bypass = z.infer<typeof Bypass>

  export const Routing = z.enum(["ellmgate", "other", "vendor", "unknown"])
  export type Routing = z.infer<typeof Routing>

  export const Account = z.enum(["work", "personal", "unknown"])
  export type Account = z.infer<typeof Account>

  export const Posture = z
    .strictObject({ bypass: Bypass.optional(), routing: Routing.optional() })
    .refine((posture) => posture.bypass !== undefined || posture.routing !== undefined, "Posture needs a value")
  export type Posture = z.infer<typeof Posture>

  export const PackageName = z
    .string()
    .max(214)
    .regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[A-Za-z0-9-~][A-Za-z0-9-._~]*$/)

  export const Finding = z.strictObject({
    componentId: ComponentId,
    catalogueId: ShadowAiCatalogue.Id,
    name: Label,
    vendor: PlainText.max(128),
    source: Source,
    version: ShortLabel.optional(),
    firstSeenAt: z.string().datetime(),
    model: ModelDetails.optional(),
    served: z.array(ServedModel).max(MAX_SERVED_MODELS).optional(),
    ecosystem: Ecosystem.optional(),
    package: PackageName.optional(),
    count: z.number().int().min(1).max(MAX_COUNT).optional(),
    exposure: Exposure.optional(),
    posture: Posture.optional(),
    account: Account.optional(),
  })
  export type Finding = z.infer<typeof Finding>

  export const Platform = z.enum(["win32", "darwin", "linux"])

  export const Report = z
    .strictObject({
      schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
      catalogueVersion: ShadowAiCatalogue.Version,
      inventory: z.literal("full"),
      hostname: PlainText.min(1).max(255),
      platform: Platform,
      scannedAt: z.string().datetime(),
      sources: z.array(Source).max(Source.options.length),
      truncated: z.boolean(),
      findings: z.array(Finding).max(MAX_FINDINGS),
    })
    .superRefine((report, context) => {
      const scanned = new Set(report.sources)
      const ids = new Set<string>()
      for (const [index, finding] of report.findings.entries()) {
        if (!scanned.has(finding.source))
          context.addIssue({
            code: "custom",
            path: ["findings", index, "source"],
            message: "A finding must come from a source the report scanned",
          })
        if (ids.has(finding.componentId))
          context.addIssue({
            code: "custom",
            path: ["findings", index, "componentId"],
            message: "Each component appears once in a report",
          })
        if ((finding.posture !== undefined || finding.account !== undefined) && finding.source !== "ai_agent")
          context.addIssue({
            code: "custom",
            path: ["findings", index, "source"],
            message: "Only an AI agent finding carries posture or an account type",
          })
        if (!finding.componentId.startsWith(finding.catalogueId))
          context.addIssue({
            code: "custom",
            path: ["findings", index, "componentId"],
            message: "The component id must start with its catalogue id",
          })
        ids.add(finding.componentId)
      }
    })
  export type Report = z.infer<typeof Report>

  export const StoredFinding = Finding.extend({ lastSeenAt: z.string().datetime() })
  export type StoredFinding = z.infer<typeof StoredFinding>

  export const AgentFindings = z.object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    userEmail: z.string(),
    userDisplayName: z.string().optional(),
    hostname: z.string(),
    platform: z.string(),
    enrollmentId: z.string().nullable(),
    catalogueVersion: z.string().nullable(),
    sources: z.array(Source),
    truncated: z.boolean(),
    findings: z.array(StoredFinding),
    lastScannedAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  export type AgentFindings = z.infer<typeof AgentFindings>

  export const FleetComponent = z.object({
    componentId: ComponentId,
    catalogueId: ShadowAiCatalogue.Id,
    name: z.string(),
    vendor: z.string(),
    source: Source,
    deviceCount: z.number().int().min(0),
    versions: z.array(z.string()).max(MAX_FLEET_VERSIONS),
    firstSeenAt: z.string().datetime(),
    lastSeenAt: z.string().datetime(),
  })
  export type FleetComponent = z.infer<typeof FleetComponent>

  export const FleetSummary = z.object({
    totalAgentsScanned: z.number().int().min(0),
    agentsWithFindings: z.number().int().min(0),
    components: z.array(FleetComponent),
  })
  export type FleetSummary = z.infer<typeof FleetSummary>
}
