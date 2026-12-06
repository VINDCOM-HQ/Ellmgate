import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { compileGlobs, type PathMatcher } from "./glob"
import { FILE_RULE_IDS, type FileRuleId } from "./types"

const GlobList = z.array(z.string().min(1).max(300)).max(500)

const RuleSettingsSchema = z
  .object({
    enabled: z.boolean(),
    include: GlobList.optional(),
    exclude: GlobList.optional(),
    tests: z.boolean().default(true),
  })
  .strict()

const PiiSchema = z
  .object({
    safeEmailDomains: z.array(z.string().min(1)).max(200),
    safeEmails: z.array(z.string().min(3)).max(200),
    safeUsers: z.array(z.string().min(1)).max(200),
    testPans: z.array(z.string().regex(/^\d{12,19}$/)).max(200),
    testIbans: z.array(z.string().regex(/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/)).max(50),
    fileExtensionTlds: z.array(z.string().regex(/^[a-z0-9]{1,8}$/)).max(100),
  })
  .strict()

const FilesSchema = z
  .object({
    maxTextBytes: z.number().int().positive(),
    maxBinaryBytes: z.number().int().positive(),
    maxLines: z.number().int().positive(),
    lineCountExtensions: z.array(z.string().regex(/^\.[a-z0-9]+$/)).max(50),
    forbidden: GlobList,
    forbiddenExceptions: GlobList,
  })
  .strict()

const CommitMsgSchema = z
  .object({
    types: z
      .array(z.string().regex(/^[a-z]+$/))
      .min(1)
      .max(20),
    maxSubjectLength: z.number().int().min(20).max(200),
  })
  .strict()

export const GuardConfigSchema = z
  .object({
    version: z.literal(1),
    textExtensions: z.array(z.string().regex(/^\.[a-z0-9.]+$/)).max(200),
    textNames: z.array(z.string().min(1)).max(100),
    tests: GlobList,
    generated: GlobList,
    rules: z.partialRecord(z.enum(FILE_RULE_IDS), RuleSettingsSchema),
    pii: PiiSchema,
    ownedDomains: z.object({ flaggedSha256: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(50) }).strict(),
    openSource: z.object({ allowContext: z.array(z.string().min(2)).max(100) }).strict(),
    brandHex: z.object({ banned: z.array(z.string().regex(/^#[0-9a-f]{6}$/)).max(50) }).strict(),
    shell: z.object({ rawRunnerPaths: GlobList }).strict(),
    files: FilesSchema,
    commitMsg: CommitMsgSchema,
    secrets: z.object({ gitleaksConfig: z.string().min(1) }).strict(),
  })
  .strict()

export type GuardConfigFile = z.infer<typeof GuardConfigSchema>
export type RuleSettings = z.infer<typeof RuleSettingsSchema>

export type CompiledRule = {
  readonly enabled: boolean
  readonly tests: boolean
  readonly included: PathMatcher
  readonly excluded: PathMatcher
}

export type ConfigMatchers = {
  readonly isForbiddenPath: PathMatcher
  readonly isForbiddenException: PathMatcher
  readonly isRawRunnerPath: PathMatcher
}

export type GuardConfig = GuardConfigFile & {
  readonly isTestPath: PathMatcher
  readonly isGeneratedPath: PathMatcher
  readonly compiled: Readonly<Record<FileRuleId, CompiledRule>>
  readonly matchers: ConfigMatchers
}

export const CONFIG_FILE = "guard.config.json"

function compileRule(settings: RuleSettings | undefined): CompiledRule {
  if (!settings) return { enabled: false, tests: true, included: () => false, excluded: () => true }
  const include = settings.include
  return {
    enabled: settings.enabled,
    tests: settings.tests,
    included: include && include.length > 0 ? compileGlobs(include) : () => true,
    excluded: compileGlobs(settings.exclude ?? []),
  }
}

export function compileConfig(file: GuardConfigFile): GuardConfig {
  const compiled = Object.fromEntries(FILE_RULE_IDS.map((id) => [id, compileRule(file.rules[id])])) as Record<
    FileRuleId,
    CompiledRule
  >
  return {
    ...file,
    isTestPath: compileGlobs(file.tests),
    isGeneratedPath: compileGlobs(file.generated),
    compiled,
    matchers: {
      isForbiddenPath: compileGlobs(file.files.forbidden),
      isForbiddenException: compileGlobs(file.files.forbiddenExceptions),
      isRawRunnerPath: compileGlobs(file.shell.rawRunnerPaths),
    },
  }
}

export function parseConfig(raw: unknown): GuardConfig {
  const result = GuardConfigSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`${CONFIG_FILE} is invalid: ${issues}`)
  }
  return compileConfig(result.data)
}

export function loadConfig(root: string): GuardConfig {
  const path = join(root, CONFIG_FILE)
  if (!existsSync(path)) throw new Error(`${CONFIG_FILE} not found at the repository root`)
  return parseConfig(JSON.parse(readFileSync(path, "utf8")))
}
