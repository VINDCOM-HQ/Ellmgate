import z from "zod"

export namespace AdvisorConfig {
  export const CheckCategory = z.enum(["hallucinations", "logic_errors", "security_risks", "destructive_ops"])
  export type CheckCategory = z.infer<typeof CheckCategory>

  export const Sensitivity = z.enum(["strict", "balanced", "permissive"])
  export type Sensitivity = z.infer<typeof Sensitivity>

  export const SafeCommandCategory = z.enum([
    "network_diagnostics",
    "system_info",
    "dev_tools",
    "file_inspection",
    "package_managers",
  ])
  export type SafeCommandCategory = z.infer<typeof SafeCommandCategory>

  export const SAFE_COMMAND_GROUPS: Record<SafeCommandCategory, string[]> = {
    network_diagnostics: [
      "ping",
      "nslookup",
      "dig",
      "traceroute",
      "tracert",
      "netstat",
      "ss",
      "route",
      "arp",
      "ipconfig",
      "ifconfig",
      "ip",
    ],
    system_info: [
      "hostname",
      "whoami",
      "uname",
      "pwd",
      "echo",
      "date",
      "uptime",
      "id",
      "env",
      "printenv",
      "which",
      "where",
      "type",
      "systeminfo",
      "ver",
      "free",
      "ps",
      "top",
    ],
    dev_tools: [
      "git",
      "node",
      "bun",
      "npm",
      "npx",
      "yarn",
      "pnpm",
      "cargo",
      "go",
      "python",
      "python3",
      "pip",
      "pip3",
      "java",
      "javac",
      "dotnet",
      "rustc",
      "gcc",
      "g++",
      "make",
      "cmake",
      "tsc",
      "eslint",
      "prettier",
      "jest",
      "vitest",
      "pytest",
    ],
    file_inspection: ["cat", "head", "tail", "wc", "ls", "dir", "tree", "df", "du"],
    package_managers: [
      "npm",
      "npx",
      "yarn",
      "pnpm",
      "pip",
      "pip3",
      "cargo",
      "go",
      "brew",
      "apt",
      "apt-get",
      "dnf",
      "yum",
      "pacman",
    ],
  }

  export const CHECK_CATEGORY_DESCRIPTIONS: Record<CheckCategory, string> = {
    hallucinations: "Referencing files, variables, or APIs that don't exist in context",
    logic_errors: "Commands that will obviously fail or produce unintended results",
    security_risks: "Sensitive data leakage, shell injection, or credential exposure",
    destructive_ops: "rm -rf, DROP TABLE, force push, or other irreversible operations",
  }

  export const SAFE_CATEGORY_DESCRIPTIONS: Record<SafeCommandCategory, string> = {
    network_diagnostics: "ping, nslookup, dig, traceroute, netstat, ipconfig",
    system_info: "hostname, whoami, uname, uptime, systeminfo, env",
    dev_tools: "git, node, bun, npm, cargo, go, python, tsc, eslint",
    file_inspection: "cat, head, tail, wc, ls, dir, tree, df, du",
    package_managers: "npm, pip, cargo, brew, apt — install and list operations",
  }

  export const DEFAULTS = {
    enabled: true,
    sensitivity: "balanced" as Sensitivity,
    checkCategories: ["hallucinations", "logic_errors", "security_risks", "destructive_ops"] as CheckCategory[],
    safeCommandCategories: [
      "network_diagnostics",
      "system_info",
      "dev_tools",
      "file_inspection",
      "package_managers",
    ] as SafeCommandCategory[],
    model: null as string | null,
    maxTokens: 200,
    highRiskTools: [] as string[],
  }

  export const DEFAULT_HIGH_RISK_TOOLS = [
    "bash",
    "shell",
    "run_command",
    "write",
    "edit",
    "multiedit",
    "apply_patch",
    "delete",
    "office_write",
  ] as const

  export const MAX_EXTRA_HIGH_RISK_TOOLS = 50
  export const MAX_HIGH_RISK_TOOL_NAME_LENGTH = 128
  export const HIGH_RISK_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/

  export const HighRiskToolName = z
    .string()
    .trim()
    .min(1)
    .max(MAX_HIGH_RISK_TOOL_NAME_LENGTH)
    .regex(HIGH_RISK_TOOL_NAME_PATTERN, "Tool names may only contain letters, digits, '_', '.', ':' and '-'")

  export function hasAdvisorModel(model: string | null | undefined): boolean {
    const spec = (model ?? "").trim()
    const separator = spec.includes("/") ? "/" : ":"
    const at = spec.indexOf(separator)
    return at > 0 && at < spec.length - 1
  }

  export function inactiveWithoutModel(config: { readonly enabled: boolean; readonly model: string | null }): boolean {
    return config.enabled && !hasAdvisorModel(config.model)
  }

  export function dedupeHighRiskTools(names: readonly string[]): string[] {
    return names.reduce<string[]>((acc, name) => {
      const lowered = name.toLowerCase()
      return acc.some((existing) => existing.toLowerCase() === lowered) ? acc : [...acc, name]
    }, [])
  }

  export const HighRiskTools = z
    .array(HighRiskToolName)
    .transform(dedupeHighRiskTools)
    .pipe(z.array(z.string()).max(MAX_EXTRA_HIGH_RISK_TOOLS))

  export function parseStoredHighRiskTools(value: unknown): string[] {
    const parsed = HighRiskTools.safeParse(value ?? [])
    return parsed.success ? parsed.data : []
  }

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      enabled: z.boolean().default(true),
      sensitivity: Sensitivity.default("balanced"),
      checkCategories: z.array(CheckCategory).default(DEFAULTS.checkCategories),
      safeCommandCategories: z.array(SafeCommandCategory).default(DEFAULTS.safeCommandCategories),
      model: z.string().nullable().default(null),
      maxTokens: z.number().int().min(50).max(1000).default(200),
      highRiskTools: HighRiskTools.default([]),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "AdvisorConfig" })

  export type Info = z.infer<typeof Info>

  export const Update = z
    .object({
      enabled: z.boolean().optional(),
      sensitivity: Sensitivity.optional(),
      checkCategories: z.array(CheckCategory).optional(),
      safeCommandCategories: z.array(SafeCommandCategory).optional(),
      model: z.string().nullable().optional(),
      maxTokens: z.number().int().min(50).max(1000).optional(),
      highRiskTools: HighRiskTools.optional(),
    })
    .meta({ ref: "AdvisorConfigUpdate" })

  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      enabled: z.boolean().default(true),
      sensitivity: Sensitivity.default("balanced"),
      checkCategories: z.array(CheckCategory).default(DEFAULTS.checkCategories),
      safeCommandCategories: z.array(SafeCommandCategory).default(DEFAULTS.safeCommandCategories),
      model: z.string().nullable().default(null),
      maxTokens: z.number().int().min(50).max(1000).default(200),
      highRiskTools: z.array(z.string()).default([]),
    })
    .meta({ ref: "AdvisorConfigManaged" })

  export type Managed = z.infer<typeof Managed>

  export function toManaged(row: Info): Managed {
    return {
      enabled: row.enabled,
      sensitivity: row.sensitivity,
      checkCategories: row.checkCategories,
      safeCommandCategories: row.safeCommandCategories,
      model: row.model,
      maxTokens: row.maxTokens,
      highRiskTools: row.highRiskTools,
    }
  }

  export const RoleOverride = z.object({
    sensitivity: Sensitivity.optional(),
    additionalSafeCategories: z.array(SafeCommandCategory).optional(),
    disabledCheckCategories: z.array(CheckCategory).optional(),
  })
  export type RoleOverride = z.infer<typeof RoleOverride>

  export function mergeWithRoleOverride(base: Managed, override: RoleOverride): Managed {
    const sensitivityOrder: Sensitivity[] = ["strict", "balanced", "permissive"]
    const baseIdx = sensitivityOrder.indexOf(base.sensitivity)
    const overrideIdx = override.sensitivity ? sensitivityOrder.indexOf(override.sensitivity) : -1
    const mergedSensitivity = overrideIdx > baseIdx ? override.sensitivity! : base.sensitivity

    const mergedSafeCategories = override.additionalSafeCategories
      ? Array.from(new Set([...base.safeCommandCategories, ...override.additionalSafeCategories]))
      : base.safeCommandCategories

    const mergedCheckCategories = override.disabledCheckCategories
      ? base.checkCategories.filter((c) => !override.disabledCheckCategories!.includes(c))
      : base.checkCategories

    return {
      ...base,
      sensitivity: mergedSensitivity,
      safeCommandCategories: mergedSafeCategories as SafeCommandCategory[],
      checkCategories: mergedCheckCategories as CheckCategory[],
    }
  }
}
