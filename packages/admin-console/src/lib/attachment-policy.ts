import { z } from "zod"

export const ATTACHMENT_POLICY_TYPE = "attachment"

const MIB = 1024 * 1024
const MIN_FORM_MB = 0.1

export const ATTACHMENT_LIMITS = {
  minBytes: 1024,
  maxFileBytes: 10 * MIB,
  maxTotalBytes: 30 * MIB,
  maxFileCount: 10,
  maxMimeTypes: 32,
  maxMimeLength: 127,
} as const

export const SUPPORTED_ATTACHMENT_MIME_TYPES = [
  { value: "image/png", label: "PNG image" },
  { value: "image/jpeg", label: "JPEG image" },
  { value: "image/gif", label: "GIF image" },
  { value: "image/webp", label: "WebP image" },
  { value: "application/pdf", label: "PDF document" },
  { value: "text/plain", label: "Plain text" },
  { value: "text/markdown", label: "Markdown" },
  { value: "text/csv", label: "CSV" },
  { value: "application/json", label: "JSON" },
  { value: "application/xml", label: "XML" },
  { value: "application/yaml", label: "YAML" },
] as const

const GATEWAY_EXACT_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-sh",
])

const TEXT_SUBTYPE = /^text\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

export function isAttachmentType(type: string): boolean {
  return type === ATTACHMENT_POLICY_TYPE
}

export function isSupportedAttachmentMime(mime: string): boolean {
  if (mime.length > ATTACHMENT_LIMITS.maxMimeLength) return false
  return GATEWAY_EXACT_MIME_TYPES.has(mime) || TEXT_SUBTYPE.test(mime)
}

const AttachmentMimeType = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isSupportedAttachmentMime, { message: "Not a file type the gateway accepts" })

const ByteLimit = (max: number) => z.number().int().min(ATTACHMENT_LIMITS.minBytes).max(max)

export const AttachmentPolicyRule = z
  .strictObject({
    allowAttachments: z.boolean().default(true),
    maxFileBytes: ByteLimit(ATTACHMENT_LIMITS.maxFileBytes).default(ATTACHMENT_LIMITS.maxFileBytes),
    maxTotalBytes: ByteLimit(ATTACHMENT_LIMITS.maxTotalBytes).default(ATTACHMENT_LIMITS.maxTotalBytes),
    maxFileCount: z.number().int().min(1).max(ATTACHMENT_LIMITS.maxFileCount).default(ATTACHMENT_LIMITS.maxFileCount),
    allowedMimeTypes: z
      .array(AttachmentMimeType)
      .max(ATTACHMENT_LIMITS.maxMimeTypes)
      .default([])
      .transform((types) => [...new Set(types)]),
  })
  .refine((rule) => rule.maxTotalBytes >= rule.maxFileBytes, {
    path: ["maxTotalBytes"],
    message: "The total size limit must be at least the per-file size limit",
  })
export type AttachmentPolicyRule = z.infer<typeof AttachmentPolicyRule>

export const AttachmentPolicyRuleShape = z.strictObject({
  allowAttachments: z.boolean().optional(),
  maxFileBytes: z.number().optional(),
  maxTotalBytes: z.number().optional(),
  maxFileCount: z.number().optional(),
  allowedMimeTypes: z.array(z.string()).optional(),
})

export interface AttachmentForm {
  allowAttachments: boolean
  maxFileMb: string
  maxTotalMb: string
  maxFileCount: string
  allowedMimeTypes: string[]
  otherMimeTypes: string
}

export type AttachmentFormPayload =
  | { readonly ok: true; readonly rules: AttachmentPolicyRule[] }
  | { readonly ok: false; readonly problem: string }

const CHECKBOX_MIME_TYPES: ReadonlySet<string> = new Set(SUPPORTED_ATTACHMENT_MIME_TYPES.map((type) => type.value))

function megabytes(bytes: number): string {
  return String(Math.round((bytes / MIB) * 100) / 100)
}

function formFromRule(rule: AttachmentPolicyRule): AttachmentForm {
  return {
    allowAttachments: rule.allowAttachments,
    maxFileMb: megabytes(rule.maxFileBytes),
    maxTotalMb: megabytes(rule.maxTotalBytes),
    maxFileCount: String(rule.maxFileCount),
    allowedMimeTypes: rule.allowedMimeTypes.filter((type) => CHECKBOX_MIME_TYPES.has(type)),
    otherMimeTypes: rule.allowedMimeTypes.filter((type) => !CHECKBOX_MIME_TYPES.has(type)).join(", "),
  }
}

export function defaultAttachmentForm(): AttachmentForm {
  return formFromRule(AttachmentPolicyRule.parse({}))
}

export function storedAttachmentRule(rules: unknown): AttachmentPolicyRule | null {
  if (!Array.isArray(rules) || rules.length !== 1) return null
  const parsed = AttachmentPolicyRule.safeParse(rules[0])
  return parsed.success ? parsed.data : null
}

export function attachmentFormFromRules(rules: unknown): AttachmentForm {
  const stored = storedAttachmentRule(rules)
  return stored === null ? defaultAttachmentForm() : formFromRule(stored)
}

function bytesFromMegabytes(raw: string, maxBytes: number): number | null {
  const value = Number(raw.trim())
  if (raw.trim() === "" || !Number.isFinite(value) || value < MIN_FORM_MB) return null
  const bytes = Math.round(value * MIB)
  return bytes > maxBytes ? null : bytes
}

function fileCount(raw: string): number | null {
  const value = Number(raw.trim())
  return Number.isInteger(value) && value >= 1 && value <= ATTACHMENT_LIMITS.maxFileCount ? value : null
}

function otherMimeTypes(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((type) => type.trim().toLowerCase())
    .filter((type) => type.length > 0)
}

export function attachmentFormPayload(form: AttachmentForm): AttachmentFormPayload {
  const maxFileBytes = bytesFromMegabytes(form.maxFileMb, ATTACHMENT_LIMITS.maxFileBytes)
  if (maxFileBytes === null) return { ok: false, problem: "Per-file size limit must be between 0.1 and 10 MB" }
  const maxTotalBytes = bytesFromMegabytes(form.maxTotalMb, ATTACHMENT_LIMITS.maxTotalBytes)
  if (maxTotalBytes === null) return { ok: false, problem: "Total size limit must be between 0.1 and 30 MB" }
  if (maxTotalBytes < maxFileBytes) {
    return { ok: false, problem: "Total size limit must be at least the per-file size limit" }
  }
  const maxFileCount = fileCount(form.maxFileCount)
  if (maxFileCount === null) return { ok: false, problem: "File count must be a whole number from 1 to 10" }
  const others = otherMimeTypes(form.otherMimeTypes)
  const unsupported = others.find((type) => !isSupportedAttachmentMime(type))
  if (unsupported !== undefined) return { ok: false, problem: `${unsupported} is not a file type the gateway accepts` }
  const allowedMimeTypes = [...new Set([...form.allowedMimeTypes, ...others])]
  if (allowedMimeTypes.length > ATTACHMENT_LIMITS.maxMimeTypes) {
    return { ok: false, problem: `Allow at most ${ATTACHMENT_LIMITS.maxMimeTypes} file types` }
  }
  return {
    ok: true,
    rules: [{ allowAttachments: form.allowAttachments, maxFileBytes, maxTotalBytes, maxFileCount, allowedMimeTypes }],
  }
}

export function formatAttachmentSummary(rules: unknown): string {
  const rule = storedAttachmentRule(rules)
  if (rule === null) return "Gateway defaults"
  if (!rule.allowAttachments) return "Attachments blocked"
  const files = `Up to ${rule.maxFileCount} file${rule.maxFileCount === 1 ? "" : "s"}`
  const types =
    rule.allowedMimeTypes.length === 0
      ? "any supported type"
      : `${rule.allowedMimeTypes.length} allowed type${rule.allowedMimeTypes.length === 1 ? "" : "s"}`
  return `${files}, ${megabytes(rule.maxFileBytes)} MB each, ${megabytes(rule.maxTotalBytes)} MB total, ${types}`
}
