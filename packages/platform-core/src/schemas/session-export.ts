import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace SessionExport {
  export const FORMAT = "ellmgate.session-export" as const
  export const VERSION = 2 as const
  export const MEDIA_TYPE = "application/vnd.ellmgate.session-export.v2+json" as const

  const KIB = 1024
  const MIB = 1024 * KIB

  export const LIMITS = {
    maxMessages: 5000,
    maxParts: 50_000,
    maxDepth: 32,
    maxTitleChars: 200,
    maxTextBytes: MIB,
    maxToolInputBytes: 16 * KIB,
    maxToolOutputBytes: 64 * KIB,
    maxDiffPathChars: 4096,
    maxDiffPatchBytes: 256 * KIB,
    defaultBundleBytes: 10 * MIB,
    ceilingBundleBytes: 25 * MIB,
    minBundleBytes: 64 * KIB,
    defaultTtlDays: 30,
    communityMaxTtlDays: 90,
    archiveMaxTtlDays: 3650,
    maxAudienceUsers: 200,
    maxAudienceRoles: 100,
    maxAudienceDepartments: 100,
  } as const

  export const TAG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/
  const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
  const VERSION_PATTERN = /^[0-9A-Za-z.+-]{1,64}$/
  const COUNT_KEY_PATTERN = /^[a-z0-9_]{1,64}$/

  function utf8Length(value: string): number {
    return new TextEncoder().encode(value).length
  }

  function boundedText(maxBytes: number) {
    return z.string().refine((value) => utf8Length(value) <= maxBytes, { message: `must be at most ${maxBytes} bytes` })
  }

  export function isRelativeSafePath(path: string): boolean {
    if (path.length === 0 || path.length > LIMITS.maxDiffPathChars) return false
    if (CONTROL_CHARACTERS.test(path)) return false
    if (path.startsWith("/") || path.startsWith("\\")) return false
    if (/^[A-Za-z]:/.test(path)) return false
    return path.split(/[\\/]/).every((segment) => segment !== "..")
  }

  const Timestamp = HouseTimestamp.Schema

  export const Title = z
    .string()
    .min(1)
    .max(LIMITS.maxTitleChars)
    .refine((value) => !CONTROL_CHARACTERS.test(value), { message: "must not contain control characters" })

  export const Tag = z.string().regex(TAG_PATTERN)

  export const Purpose = z.enum(["colleague", "support", "archive"])
  export type Purpose = z.infer<typeof Purpose>

  export const Access = z.enum(["view"])
  export type Access = z.infer<typeof Access>

  export const Surface = z.enum(["tui", "desktop", "vscode"])

  export const TextPart = z.strictObject({ type: z.literal("text"), text: boundedText(LIMITS.maxTextBytes) })

  export const ReasoningPart = z.strictObject({ type: z.literal("reasoning"), text: boundedText(LIMITS.maxTextBytes) })

  export const ToolPart = z.strictObject({
    type: z.literal("tool"),
    callId: z.string().min(1).max(128),
    name: z.string().regex(TOOL_NAME_PATTERN),
    status: z.enum(["pending", "running", "completed", "error"]),
    input: boundedText(LIMITS.maxToolInputBytes),
    output: boundedText(LIMITS.maxToolOutputBytes),
    outputTruncated: z.boolean(),
  })

  export const DiffPart = z.strictObject({
    type: z.literal("diff"),
    path: z.string().refine(isRelativeSafePath, { message: "must be a relative path inside the workspace" }),
    patch: boundedText(LIMITS.maxDiffPatchBytes),
  })

  export const AttachmentOmittedPart = z.strictObject({
    type: z.literal("attachment_omitted"),
    mime: z.string().min(1).max(255),
    filename: z.string().min(1).max(255).optional(),
    bytes: z.number().int().nonnegative().optional(),
  })

  export const Part = z.discriminatedUnion("type", [TextPart, ReasoningPart, ToolPart, DiffPart, AttachmentOmittedPart])
  export type Part = z.infer<typeof Part>

  export const Message = z.strictObject({
    id: z.string().min(1).max(128),
    role: z.enum(["user", "assistant"]),
    createdAt: Timestamp,
    model: z.string().min(1).max(256).optional(),
    parts: z.array(Part).max(LIMITS.maxParts),
  })
  export type Message = z.infer<typeof Message>

  export const Producer = z.strictObject({
    kind: z.literal("engine"),
    surface: Surface,
    engineVersion: z.string().regex(VERSION_PATTERN),
  })

  export const Session = z.strictObject({
    title: Title,
    createdAt: Timestamp,
    updatedAt: Timestamp,
    models: z.array(z.string().min(1).max(256)).max(32),
  })

  export const Stats = z.strictObject({
    messages: z.number().int().nonnegative(),
    parts: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    diffs: z.number().int().nonnegative(),
    durationMs: z.number().int().nonnegative(),
  })
  export type Stats = z.infer<typeof Stats>

  export const Redaction = z.strictObject({
    scanner: z.string().min(1).max(64),
    version: z.string().regex(VERSION_PATTERN),
    counts: z
      .record(z.string().regex(COUNT_KEY_PATTERN), z.number().int().nonnegative())
      .refine((counts) => Object.keys(counts).length <= 64, { message: "at most 64 redaction counters" }),
  })
  export type Redaction = z.infer<typeof Redaction>

  export function computeStats(messages: readonly Message[], durationMs: number): Stats {
    const parts = messages.flatMap((message) => message.parts)
    return {
      messages: messages.length,
      parts: parts.length,
      toolCalls: parts.filter((part) => part.type === "tool").length,
      diffs: parts.filter((part) => part.type === "diff").length,
      durationMs,
    }
  }

  export const Bundle = z
    .strictObject({
      format: z.literal(FORMAT),
      version: z.literal(VERSION),
      producer: Producer,
      exportedAt: Timestamp,
      tag: Tag.optional(),
      session: Session,
      messages: z.array(Message).max(LIMITS.maxMessages),
      stats: Stats,
      redaction: Redaction,
    })
    .superRefine((bundle, ctx) => {
      const expected = computeStats(bundle.messages, bundle.stats.durationMs)
      if (expected.parts > LIMITS.maxParts) {
        ctx.addIssue({ code: "custom", path: ["messages"], message: `at most ${LIMITS.maxParts} parts in total` })
      }
      const mismatched = (["messages", "parts", "toolCalls", "diffs"] as const).filter(
        (key) => expected[key] !== bundle.stats[key],
      )
      for (const key of mismatched) {
        ctx.addIssue({ code: "custom", path: ["stats", key], message: "does not match the bundle contents" })
      }
      if (HouseTimestamp.millis(bundle.session.updatedAt) < HouseTimestamp.millis(bundle.session.createdAt)) {
        ctx.addIssue({ code: "custom", path: ["session", "updatedAt"], message: "precedes createdAt" })
      }
    })
  export type Bundle = z.infer<typeof Bundle>

  export const DepartmentAudience = z.strictObject({
    id: z.string().uuid(),
    includeSubDepartments: z.boolean(),
  })

  export const Audience = z.strictObject({
    users: z.array(z.string().uuid()).max(LIMITS.maxAudienceUsers).default([]),
    roles: z.array(z.string().uuid()).max(LIMITS.maxAudienceRoles).default([]),
    departments: z.array(DepartmentAudience).max(LIMITS.maxAudienceDepartments).default([]),
    access: Access.default("view"),
  })
  export type Audience = z.infer<typeof Audience>

  export const ShareOptions = z.strictObject({
    purpose: Purpose.default("colleague"),
    ttlDays: z.number().int().min(1).max(LIMITS.archiveMaxTtlDays).optional(),
    audience: Audience,
  })
  export type ShareOptions = z.infer<typeof ShareOptions>

  export const UploadRequest = z.strictObject({ bundle: Bundle, share: ShareOptions })
  export type UploadRequest = z.infer<typeof UploadRequest>

  export const PatchRequest = z
    .strictObject({
      audience: Audience.optional(),
      expiresAt: HouseTimestamp.Schema.optional(),
      tag: Tag.nullable().optional(),
    })
    .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
      message: "at least one field must be provided",
    })
  export type PatchRequest = z.infer<typeof PatchRequest>

  export const LegalHoldRequest = z.strictObject({ hold: z.boolean() })

  export const Policy = z
    .strictObject({
      enabled: z.boolean(),
      maxBundleBytes: z.number().int().min(LIMITS.minBundleBytes).max(LIMITS.ceilingBundleBytes),
      defaultTtlDays: z.number().int().min(1).max(LIMITS.archiveMaxTtlDays),
      maxTtlDays: z.number().int().min(1).max(LIMITS.archiveMaxTtlDays),
      allowedPurposes: z
        .array(Purpose)
        .min(1)
        .refine((values) => new Set(values).size === values.length, { message: "purposes must be unique" }),
      audience: z.strictObject({
        users: z.boolean(),
        roles: z.boolean(),
        departments: z.boolean(),
        includeSubDepartments: z.boolean(),
      }),
      supportRoleIds: z.array(z.string().uuid()).max(50),
      includeReasoning: z.boolean(),
      toolOutput: z.enum(["truncated", "none"]),
      secretHandling: z.enum(["redact", "block"]),
      ownerCanDelete: z.boolean(),
      adminContentAccess: z.enum(["full", "support_and_hold_only"]),
      ownerCanDownload: z.boolean().optional(),
    })
    .refine((policy) => policy.defaultTtlDays <= policy.maxTtlDays, {
      path: ["defaultTtlDays"],
      message: "must not exceed maxTtlDays",
    })
  export type Policy = z.infer<typeof Policy>

  export const DEFAULT_POLICY: Policy = {
    enabled: true,
    maxBundleBytes: LIMITS.defaultBundleBytes,
    defaultTtlDays: LIMITS.defaultTtlDays,
    maxTtlDays: LIMITS.communityMaxTtlDays,
    allowedPurposes: ["colleague", "support"],
    audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
    supportRoleIds: [],
    includeReasoning: false,
    toolOutput: "truncated",
    secretHandling: "redact",
    ownerCanDelete: true,
    adminContentAccess: "full",
    ownerCanDownload: true,
  }

  export function chatDownloadAllowed(policy: Pick<Policy, "ownerCanDownload">): boolean {
    return policy.ownerCanDownload !== false
  }

  export type EnginePolicy = Omit<Policy, "ownerCanDownload">

  export function enginePolicy(policy: Policy): EnginePolicy {
    const { ownerCanDownload: _ownerCanDownload, ...engine } = policy
    return engine
  }

  export function jsonDepth(value: unknown): number {
    const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 1 }]
    let deepest = 0
    while (stack.length > 0) {
      const next = stack.pop()
      if (!next) break
      const { node, depth } = next
      if (node === null || typeof node !== "object") {
        deepest = Math.max(deepest, depth - 1)
        continue
      }
      deepest = Math.max(deepest, depth)
      if (deepest > LIMITS.maxDepth + 1) return deepest
      const children = Array.isArray(node) ? node : Object.values(node as Record<string, unknown>)
      for (const child of children) stack.push({ node: child, depth: depth + 1 })
    }
    return deepest
  }
}
