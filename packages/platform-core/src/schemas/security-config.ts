import z from "zod"
import { ShadowAiSettings } from "./shadow-ai-settings"

function isSafeRegex(pattern: string): boolean {
  const withoutCharClasses = pattern.replace(/\[(?:[^\]\\]|\\.)*\]/g, "X")

  if (/\((?:\?[:=!])?[^)]*[+*]\)[+*?]/.test(withoutCharClasses)) return false
  if (/\((?:\?[:=!])?[^)]*[+*]\)\{/.test(withoutCharClasses)) return false

  if (/[+*}\d][+*]/.test(withoutCharClasses)) return false

  const boundedRe = /\{(?:\d+,)?(\d+)\}/g
  let bm: RegExpExecArray | null
  while ((bm = boundedRe.exec(withoutCharClasses)) !== null) {
    if (bm[1] && parseInt(bm[1], 10) > 1000) return false
  }

  const altGroupRe = /\((?:\?:)?([^)]+)\)[+*{]/g
  let ag: RegExpExecArray | null
  while ((ag = altGroupRe.exec(withoutCharClasses)) !== null) {
    const inner = ag[1]
    if (!inner) continue
    const branches = inner.split("|")
    if (branches.length >= 2) {
      if (branches.some((b) => /[+*]/.test(b))) return false
    }
  }

  let re: RegExp
  try {
    re = new RegExp(pattern)
  } catch {
    return false
  }

  if (re.test("")) return false

  const probeStrings = [
    "a".repeat(30) + "!",
    "0".repeat(30) + "!",
    "aaa@aaa@aaa@aaa@aaa@aaa@aaa!",
    " ".repeat(30) + "x",
  ]
  const globalRe = new RegExp(pattern, "g")
  const budgetMs = 10
  for (const probe of probeStrings) {
    const start = performance.now()
    globalRe.lastIndex = 0
    globalRe.test(probe)
    if (performance.now() - start > budgetMs) return false
  }

  return true
}

export namespace SecurityConfig {
  export const MaskedTerm = z.object({
    id: z.string().uuid(),
    term: z.string().min(1).max(200),
    replacement: z.string().max(50).default("[MASKED]"),
    caseSensitive: z.boolean().default(false),
  })
  export type MaskedTerm = z.infer<typeof MaskedTerm>

  export const CustomPattern = z.object({
    id: z.string().uuid(),
    name: z.string().min(1).max(100),
    regex: z
      .string()
      .min(1)
      .max(500)
      .refine(
        (val) => {
          try {
            new RegExp(val)
            return true
          } catch {
            return false
          }
        },
        { message: "Invalid regular expression syntax" },
      )
      .refine((val) => isSafeRegex(val), {
        message: "Regex pattern rejected: potential catastrophic backtracking (ReDoS)",
      }),
    severity: z.enum(["low", "medium", "high", "critical"]),
    action: z.enum(["audit", "redact", "block"]),
  })
  export type CustomPattern = z.infer<typeof CustomPattern>

  export const CanaryAction = z.enum(["alert", "block"])
  export type CanaryAction = z.infer<typeof CanaryAction>

  export const DEFAULT_CANARY_ACTION: CanaryAction = "alert"

  export function canaryActionOf(settings: { readonly action?: CanaryAction | undefined }): CanaryAction {
    return settings.action ?? DEFAULT_CANARY_ACTION
  }

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      enabled: z.boolean().default(true),
      secretScanning: z.object({
        enabled: z.boolean().default(true),
        action: z.enum(["redact", "block", "audit"]).default("redact"),
      }),
      injectionDetection: z.object({
        enabled: z.boolean().default(true),
        action: z.enum(["warn", "block", "audit"]).default("warn"),
        sensitivity: z.enum(["low", "medium", "high"]).default("medium"),
      }),
      canaryTokens: z.object({
        enabled: z.boolean().default(false),
        action: CanaryAction.optional(),
      }),
      customPatterns: z.array(CustomPattern).max(100).default([]),
      termMasking: z.object({
        enabled: z.boolean().default(false),
        terms: z.array(MaskedTerm).max(500).default([]),
      }),
      allowlist: z.array(z.string().min(1).max(256)).max(500).default([]),
      pciProtection: z.object({
        enabled: z.boolean().default(false),
        action: z.enum(["redact", "block", "audit"]).default("redact"),
        validateLuhn: z.boolean().default(true),
      }),
      piiProtection: z.object({
        enabled: z.boolean().default(false),
        action: z.enum(["redact", "block", "audit"]).default("redact"),
      }),
      shadowAiDiscovery: ShadowAiSettings.Discovery,
      storeTraceSpans: z.boolean().default(true),
      allowOpenTelemetryExport: z.boolean().default(false),
      allowOperationalLogExport: z.boolean().default(false),
      allowObservabilityContentAccess: z.boolean().default(false),
      siemExportEnabled: z.boolean().default(false),
      siemExportWebhookUrl: z.string().url().max(2048).nullable().optional(),
      siemExportIntervalMinutes: z.number().int().min(15).max(1440).default(60),
      redactToolOutputSecrets: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "SecurityConfig" })

  export type Info = z.infer<typeof Info>

  export const PACK_EXCLUDED_KEYS = ["siemExportWebhookUrl"] as const

  export const PackPortable = z.object({
    allowlist: Info.shape.allowlist,
    storeTraceSpans: Info.shape.storeTraceSpans,
    allowOperationalLogExport: Info.shape.allowOperationalLogExport,
    siemExportEnabled: Info.shape.siemExportEnabled,
    siemExportIntervalMinutes: Info.shape.siemExportIntervalMinutes,
  })

  export type PackPortable = z.infer<typeof PackPortable>

  export const Update = z
    .object({
      enabled: z.boolean().optional(),
      secretScanning: z
        .object({
          enabled: z.boolean().optional(),
          action: z.enum(["redact", "block", "audit"]).optional(),
        })
        .optional(),
      injectionDetection: z
        .object({
          enabled: z.boolean().optional(),
          action: z.enum(["warn", "block", "audit"]).optional(),
          sensitivity: z.enum(["low", "medium", "high"]).optional(),
        })
        .optional(),
      canaryTokens: z
        .object({
          enabled: z.boolean().optional(),
          action: CanaryAction.optional(),
        })
        .optional(),
      customPatterns: z.array(CustomPattern).max(100).optional(),
      allowlist: z.array(z.string().min(1).max(256)).max(500).optional(),
      termMasking: z
        .object({
          enabled: z.boolean().optional(),
          terms: z.array(MaskedTerm).optional(),
        })
        .optional(),
      pciProtection: z
        .object({
          enabled: z.boolean().optional(),
          action: z.enum(["redact", "block", "audit"]).optional(),
          validateLuhn: z.boolean().optional(),
        })
        .optional(),
      piiProtection: z
        .object({
          enabled: z.boolean().optional(),
          action: z.enum(["redact", "block", "audit"]).optional(),
        })
        .optional(),
      shadowAiDiscovery: ShadowAiSettings.Update.optional(),
      storeTraceSpans: z.boolean().optional(),
      allowOpenTelemetryExport: z.boolean().optional(),
      allowOperationalLogExport: z.boolean().optional(),
      allowObservabilityContentAccess: z.boolean().optional(),
      siemExportEnabled: z.boolean().optional(),
      siemExportWebhookUrl: z.string().url().max(2048).nullable().optional(),
      siemExportIntervalMinutes: z.number().int().min(15).max(1440).optional(),
      redactToolOutputSecrets: z.boolean().optional(),
    })
    .meta({ ref: "SecurityConfigUpdate" })

  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      enabled: z.boolean().default(true),
      secretScanning: z.object({
        enabled: z.boolean().default(true),
        action: z.enum(["redact", "block", "audit"]).default("redact"),
      }),
      injectionDetection: z.object({
        enabled: z.boolean().default(true),
        action: z.enum(["warn", "block", "audit"]).default("warn"),
        sensitivity: z.enum(["low", "medium", "high"]).default("medium"),
      }),
      canaryTokens: z.object({
        enabled: z.boolean().default(false),
      }),
      allowlist: z.array(z.string().min(1).max(256)).max(500).default([]),
      customPatterns: z
        .array(
          z.object({
            name: z.string(),
            regex: z.string().refine(
              (val) => {
                try {
                  new RegExp(val)
                  return isSafeRegex(val)
                } catch {
                  return false
                }
              },
              { message: "Invalid or unsafe regex" },
            ),
            severity: z.enum(["low", "medium", "high", "critical"]),
            action: z.enum(["audit", "redact", "block"]),
          }),
        )
        .max(100)
        .default([]),
      termMasking: z.object({
        enabled: z.boolean().default(false),
        terms: z
          .array(
            z.object({
              term: z.string(),
              replacement: z.string(),
              caseSensitive: z.boolean(),
            }),
          )
          .default([]),
      }),
      pciProtection: z.object({
        enabled: z.boolean().default(false),
        action: z.enum(["redact", "block", "audit"]).default("redact"),
        validateLuhn: z.boolean().default(true),
      }),
      piiProtection: z.object({
        enabled: z.boolean().default(false),
        action: z.enum(["redact", "block", "audit"]).default("redact"),
      }),
      shadowAiDiscovery: ShadowAiSettings.Managed,
      allowOpenTelemetryExport: z.boolean().default(false),
      allowOperationalLogExport: z.boolean().default(false),
      allowObservabilityContentAccess: z.boolean().default(false),
      redactToolOutputSecrets: z.boolean().default(true),
    })
    .meta({ ref: "SecurityConfigManaged" })

  export type Managed = z.infer<typeof Managed>

  export const DEFAULTS: Managed = {
    enabled: true,
    secretScanning: { enabled: true, action: "redact" },
    injectionDetection: { enabled: true, action: "warn", sensitivity: "medium" },
    canaryTokens: { enabled: false },
    customPatterns: [],
    termMasking: { enabled: false, terms: [] },
    allowlist: [],
    pciProtection: { enabled: false, action: "redact", validateLuhn: true },
    piiProtection: { enabled: false, action: "redact" },
    shadowAiDiscovery: ShadowAiSettings.DISABLED,
    allowOpenTelemetryExport: false,
    allowOperationalLogExport: false,
    allowObservabilityContentAccess: false,
    redactToolOutputSecrets: true,
  }

  export function toManaged(row: Info): Managed {
    return {
      enabled: row.enabled,
      secretScanning: row.secretScanning,
      injectionDetection: row.injectionDetection,
      canaryTokens: { enabled: row.canaryTokens.enabled },
      allowlist: row.allowlist,
      customPatterns: row.customPatterns.map((p) => ({
        name: p.name,
        regex: p.regex,
        severity: p.severity,
        action: p.action,
      })),
      termMasking: row.termMasking
        ? {
            enabled: row.termMasking.enabled,
            terms: row.termMasking.terms.map((t) => ({
              term: t.term,
              replacement: t.replacement,
              caseSensitive: t.caseSensitive,
            })),
          }
        : { enabled: false, terms: [] },
      pciProtection: row.pciProtection ?? { enabled: false, action: "redact", validateLuhn: true },
      piiProtection: row.piiProtection ?? { enabled: false, action: "redact" },
      shadowAiDiscovery: ShadowAiSettings.normalise(row.shadowAiDiscovery),
      allowOpenTelemetryExport: row.allowOpenTelemetryExport ?? false,
      allowOperationalLogExport: row.allowOperationalLogExport ?? false,
      allowObservabilityContentAccess: row.allowObservabilityContentAccess ?? false,
      redactToolOutputSecrets: row.redactToolOutputSecrets ?? true,
    }
  }
}
