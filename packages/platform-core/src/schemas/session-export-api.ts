import z from "zod"
import { HouseTimestamp } from "./house-timestamp"
import { SessionExport } from "./session-export"

export namespace SessionExportApi {
  const Count = z.number().int().nonnegative()
  const RedactionCounts = z.record(z.string(), Count)
  const IsoTime = HouseTimestamp.Schema

  export const Surface = SessionExport.Surface
  export type Surface = z.infer<typeof Surface>

  export const PolicyStatus = z.object({
    policy: SessionExport.Policy,
    available: z.boolean(),
  })
  export type PolicyStatus = z.infer<typeof PolicyStatus>

  export const PreviewRequest = z.strictObject({
    surface: Surface,
    tag: SessionExport.Tag.optional(),
  })
  export type PreviewRequest = z.infer<typeof PreviewRequest>

  export const Preview = z.object({
    previewId: z.string().regex(/^[0-9a-f]{32}$/),
    expiresAt: HouseTimestamp.Schema,
    title: z.string(),
    bytes: Count,
    stats: z.object({
      messages: Count,
      parts: Count,
      toolCalls: Count,
      diffs: Count,
      durationMs: Count,
    }),
    redaction: z.object({
      scanner: z.string(),
      version: z.string(),
      counts: RedactionCounts,
      total: Count,
    }),
    includesReasoning: z.boolean(),
    toolOutput: z.enum(["truncated", "none"]),
    truncatedToolOutputs: Count,
    omittedAttachments: Count,
  })
  export type Preview = z.infer<typeof Preview>

  export const CreateRequest = z.strictObject({
    previewId: z.string().min(1),
    purpose: SessionExport.Purpose.optional(),
    ttlDays: z.number().int().min(1).max(SessionExport.LIMITS.archiveMaxTtlDays).optional(),
    audience: z
      .strictObject({
        users: z.array(z.string().uuid()).max(SessionExport.LIMITS.maxAudienceUsers).optional(),
        roles: z.array(z.string().uuid()).max(SessionExport.LIMITS.maxAudienceRoles).optional(),
        departments: z
          .array(SessionExport.DepartmentAudience)
          .max(SessionExport.LIMITS.maxAudienceDepartments)
          .optional(),
        access: SessionExport.Access.optional(),
      })
      .optional(),
  })
  export type CreateRequest = z.infer<typeof CreateRequest>

  export const Receipt = z.object({
    id: z.string().uuid(),
    expiresAt: IsoTime,
    contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
    redactionCounts: RedactionCounts,
    injectionSuspected: z.boolean(),
    replayed: z.boolean(),
  })
  export type Receipt = z.infer<typeof Receipt>

  export const Status = z.enum(["live", "expired", "revoked"])
  export type Status = z.infer<typeof Status>

  export const AccessVia = z.enum(["owner", "admin", "grant"])
  export type AccessVia = z.infer<typeof AccessVia>

  export const Owner = z.object({
    id: z.string().uuid(),
    email: z.string(),
    displayName: z.string(),
  })
  export type Owner = z.infer<typeof Owner>

  export const Summary = z.object({
    id: z.string().uuid(),
    title: z.string(),
    tag: z.string().nullable(),
    purpose: SessionExport.Purpose,
    origin: z.string(),
    owner: Owner.nullable(),
    status: Status,
    legalHold: z.boolean(),
    injectionSuspected: z.boolean(),
    createdAt: IsoTime,
    expiresAt: IsoTime,
    revokedAt: IsoTime.nullable(),
    bundleBytes: Count,
    stats: z.object({ messages: Count, parts: Count, toolCalls: Count, diffs: Count }),
    producer: z.object({ surface: z.string().nullable(), version: z.string().nullable() }),
    redactionCounts: RedactionCounts,
    audience: z.object({ users: Count, roles: Count, departments: Count, access: SessionExport.Access }),
    permissions: z.object({
      via: AccessVia.nullable(),
      readContent: z.boolean(),
      update: z.boolean(),
      revoke: z.boolean(),
      delete: z.boolean(),
      legalHold: z.boolean(),
      accessLog: z.boolean(),
    }),
  })
  export type Summary = z.infer<typeof Summary>

  export const SummaryList = z.object({
    data: z.array(Summary),
    nextCursor: z.string().nullable(),
  })
  export type SummaryList = z.infer<typeof SummaryList>

  export const ListScope = z.enum(["mine", "shared", "all"])
  export type ListScope = z.infer<typeof ListScope>

  export const AudienceUser = z.object({ id: z.string().uuid(), displayName: z.string(), email: z.string() })
  export type AudienceUser = z.infer<typeof AudienceUser>

  export const AudienceRole = z.object({ id: z.string().uuid(), name: z.string() })
  export type AudienceRole = z.infer<typeof AudienceRole>

  export const AudienceDepartment = z.object({ id: z.string().uuid(), name: z.string(), code: z.string() })
  export type AudienceDepartment = z.infer<typeof AudienceDepartment>

  export const AudienceFlags = z.object({
    users: z.boolean(),
    roles: z.boolean(),
    departments: z.boolean(),
    includeSubDepartments: z.boolean(),
  })
  export type AudienceFlags = z.infer<typeof AudienceFlags>

  export const AudienceCandidates = z.object({
    users: z.array(AudienceUser),
    roles: z.array(AudienceRole),
    departments: z.array(AudienceDepartment),
    supportRoles: z.array(AudienceRole),
    audience: AudienceFlags,
  })
  export type AudienceCandidates = z.infer<typeof AudienceCandidates>

  export const Revocation = z.object({
    id: z.string().uuid(),
    revoked: z.boolean(),
    revokedAt: IsoTime,
  })
  export type Revocation = z.infer<typeof Revocation>

  export const AUDIENCE_QUERY_MAX_CHARS = 100
}
