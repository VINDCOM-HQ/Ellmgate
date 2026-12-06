import { existsSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { loadEditions } from "../../../../scripts/community/editions"
import { isUnderEnterpriseRoot } from "../../../../scripts/local-db/hooks"

export const STACK_EXTENSION_HOOK_FILE = join("scripts", "conformance-stack-extension.ts")

export const NO_STACK_EXTENSION_REASON =
  "this tree has no Enterprise stack extension, so cases with extension blocks cannot run"

const SQL_NAME = /^[a-z][a-z0-9_]{0,62}$/
const TEST_DATABASE = /^[a-z][a-z0-9_]{0,57}_test$/

export const ExtensionSecretSpec = z.strictObject({
  name: z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/),
  label: z.string().trim().min(1).max(120),
})
export type ExtensionSecretSpec = z.infer<typeof ExtensionSecretSpec>

export const ExtensionDatabaseSpec = z.strictObject({
  name: z.string().regex(TEST_DATABASE, "must be a lowercase database name ending in _test"),
  role: z.string().regex(SQL_NAME, "must be a lowercase role name"),
  passwordSecret: z.string().min(1),
  extensions: z.array(z.string().regex(SQL_NAME, "must be a lowercase Postgres extension name")).default([]),
})
export type ExtensionDatabaseSpec = z.infer<typeof ExtensionDatabaseSpec>

export const ExtensionDeclarations = z
  .strictObject({
    secrets: z.array(ExtensionSecretSpec).max(16),
    databases: z.array(ExtensionDatabaseSpec).max(4),
  })
  .superRefine((value, context) => {
    const names = value.secrets.map((secret) => secret.name)
    if (new Set(names).size !== names.length)
      context.addIssue({ code: "custom", path: ["secrets"], message: "secret names must be unique" })
    for (const [index, database] of value.databases.entries())
      if (!names.includes(database.passwordSecret))
        context.addIssue({
          code: "custom",
          path: ["databases", index, "passwordSecret"],
          message: `the database password secret ${database.passwordSecret} is not a declared secret`,
        })
  })
export type ExtensionDeclarations = z.infer<typeof ExtensionDeclarations>

export type ExtensionRunResult = { readonly ok: boolean; readonly output: string }

export type ExtensionTools = {
  readonly childEnv: (extra: Readonly<Record<string, string>>) => Record<string, string>
  readonly run: (argv: readonly string[], cwd: string, env: Readonly<Record<string, string>>) => ExtensionRunResult
  readonly waitForHttp: (url: string, timeoutMs: number, accept: (status: number) => boolean) => Promise<boolean>
}

export { AUXILIARY_MODEL_PREFIX } from "../upstream/script"

export type ExtensionContext = {
  readonly repoRoot: string
  readonly stateDir: string
  readonly logDir: string
  readonly port: number
  readonly consoleOrigin: string
  readonly providerUrl: string
  readonly redisUrl: string
  readonly entitlementPublicKeyPem: string
  readonly secrets: Readonly<Record<string, string>>
  readonly databaseUrls: Readonly<Record<string, string>>
  readonly tools: ExtensionTools
}

export type ExtensionSidecar = {
  readonly name: string
  readonly title: string
  readonly argv: readonly string[]
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly marker: string
  readonly healthPath: string
  readonly startTimeoutMs: number
}

export const ExtensionSidecarSpec = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  title: z.string().trim().min(1).max(80),
  argv: z.array(z.string().min(1)).min(1),
  cwd: z.string().min(1),
  env: z.record(z.string(), z.string()),
  marker: z.string().min(8),
  healthPath: z.string().regex(/^\/[A-Za-z0-9/_-]*$/),
  startTimeoutMs: z.number().int().min(1000).max(600_000),
})

export type ExtensionCaseRun = {
  readonly tenantId: string
  readonly entitled: boolean
  readonly blocks: Readonly<Record<string, unknown>>
}

export type StackExtensionHook = ExtensionDeclarations & {
  readonly validate: (blocks: Readonly<Record<string, unknown>>) => readonly string[]
  readonly consoleEnv: (context: ExtensionContext) => Readonly<Record<string, string>>
  readonly gatewayEnv: (context: ExtensionContext) => Readonly<Record<string, string>>
  readonly sidecar: (context: ExtensionContext, tenantId: string) => ExtensionSidecar
  readonly prepare: (context: ExtensionContext, run: ExtensionCaseRun) => Promise<void>
}

const HOOK_FUNCTIONS = ["validate", "consoleEnv", "gatewayEnv", "sidecar", "prepare"] as const

type HookFunctions = Omit<StackExtensionHook, keyof ExtensionDeclarations>

function hasHookFunctions(value: unknown): value is HookFunctions & object {
  if (typeof value !== "object" || value === null) return false
  return HOOK_FUNCTIONS.every((name) => typeof Reflect.get(value, name) === "function")
}

export function toStackExtensionHook(value: unknown, path: string): StackExtensionHook {
  if (!hasHookFunctions(value))
    throw new Error(`the stack extension hook ${path} does not export ${HOOK_FUNCTIONS.join(", ")}`)
  const declared = ExtensionDeclarations.safeParse({
    secrets: Reflect.get(value, "secrets"),
    databases: Reflect.get(value, "databases"),
  })
  if (!declared.success)
    throw new Error(`the stack extension hook ${path} declares invalid secrets or databases: ${declared.error.message}`)
  return {
    ...declared.data,
    validate: (blocks) => value.validate(blocks),
    consoleEnv: (context) => value.consoleEnv(context),
    gatewayEnv: (context) => value.gatewayEnv(context),
    sidecar: (context, tenantId) => ExtensionSidecarSpec.parse(value.sidecar(context, tenantId)),
    prepare: (context, run) => value.prepare(context, run),
  }
}

export function stackExtensionHookPaths(repoRoot: string): string[] {
  if (!existsSync(join(repoRoot, "editions.json"))) return []
  const editions = loadEditions(repoRoot)
  return editions.enterprise
    .filter((entry) => isUnderEnterpriseRoot(entry.path, editions.enterpriseRoot))
    .map((entry) => join(repoRoot, entry.path, STACK_EXTENSION_HOOK_FILE))
    .filter((path) => existsSync(path))
}

export async function loadStackExtension(repoRoot: string): Promise<StackExtensionHook | null> {
  const paths = stackExtensionHookPaths(repoRoot)
  const [only, ...rest] = paths
  if (only === undefined) return null
  if (rest.length > 0) throw new Error(`more than one stack extension hook was found: ${paths.join(", ")}`)
  const loaded: unknown = await import(only)
  return toStackExtensionHook(loaded, only)
}
