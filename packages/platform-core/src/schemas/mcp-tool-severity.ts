import z from "zod"

export const MCP_ANNOTATION_TRUST_LEVELS = ["untrusted", "trusted"] as const

export type McpAnnotationTrust = (typeof MCP_ANNOTATION_TRUST_LEVELS)[number]

export const MCP_ANNOTATION_TRUST_DEFAULT: McpAnnotationTrust = "untrusted"

export const McpAnnotationTrustSchema = z.enum(MCP_ANNOTATION_TRUST_LEVELS)

export type McpEffectiveSeverity = "read" | "unknown" | "destructive" | "forced"

export const MCP_TOOL_SEVERITY_REASONS = [
  "admin_override",
  "annotations_untrusted",
  "annotation_read_only",
  "annotation_not_destructive",
  "annotation_destructive",
] as const

export type McpToolSeverityReason = (typeof MCP_TOOL_SEVERITY_REASONS)[number]

export const McpToolSeverityReasonSchema = z.enum(MCP_TOOL_SEVERITY_REASONS)

export interface McpToolSeverityInput {
  readonly severityOverride: McpEffectiveSeverity | null | undefined
  readonly readOnlyHint: boolean | null | undefined
  readonly destructiveHint: boolean | null | undefined
}

export interface McpToolEffectiveSeverity {
  readonly severity: McpEffectiveSeverity
  readonly reason: McpToolSeverityReason
}

export function parseMcpAnnotationTrust(value: unknown): McpAnnotationTrust {
  const parsed = McpAnnotationTrustSchema.safeParse(value)
  return parsed.success ? parsed.data : MCP_ANNOTATION_TRUST_DEFAULT
}

function severityFromTrustedHints(input: McpToolSeverityInput): McpToolEffectiveSeverity {
  if (input.readOnlyHint === true) return { severity: "read", reason: "annotation_read_only" }
  if (input.destructiveHint === false) return { severity: "unknown", reason: "annotation_not_destructive" }
  return { severity: "destructive", reason: "annotation_destructive" }
}

export function resolveMcpToolSeverity(
  input: McpToolSeverityInput,
  trust: McpAnnotationTrust,
): McpToolEffectiveSeverity {
  if (input.severityOverride) return { severity: input.severityOverride, reason: "admin_override" }
  if (trust !== "trusted") return { severity: "destructive", reason: "annotations_untrusted" }
  return severityFromTrustedHints(input)
}
