import { createHash, randomBytes } from "node:crypto"
import { childEnv, run, waitForHttp } from "../stack/processes"
import { databaseUrl, postgresAdminUrl, redisUrl } from "../stack/services"
import type { StackState } from "../stack/state"
import {
  type ExtensionContext,
  type ExtensionDeclarations,
  type ExtensionSidecar,
  type ExtensionTools,
  NO_STACK_EXTENSION_REASON,
  type StackExtensionHook,
} from "./hook"

export type ExtensionBlocks = Readonly<Record<string, unknown>>

export type ExtensionStackView = {
  readonly repoRoot: string
  readonly dir: string
  readonly logDir: string
  readonly state: StackState
}

export const SYSTEM_TOOLS: ExtensionTools = {
  childEnv,
  run: (argv, cwd, env) => run(argv, cwd, env),
  waitForHttp: (url, timeoutMs, accept) => waitForHttp(url, timeoutMs, accept),
}

export function extensionBlocksOf(spec: object): ExtensionBlocks {
  const blocks = "extensionBlocks" in spec ? spec.extensionBlocks : undefined
  if (typeof blocks !== "object" || blocks === null) return {}
  return Object.fromEntries(Object.entries(blocks).filter(([, value]) => value !== undefined))
}

export function usesExtension(spec: object): boolean {
  return Object.keys(extensionBlocksOf(spec)).length > 0
}

export function neededExtension(specs: readonly object[]): boolean {
  return specs.some(usesExtension)
}

export function requireExtension(hook: StackExtensionHook | null): StackExtensionHook {
  if (hook === null) throw new Error(NO_STACK_EXTENSION_REASON)
  return hook
}

export function extensionBlockIssues(
  hook: StackExtensionHook | null,
  specs: readonly ({ readonly id: string } & object)[],
): string[] {
  return specs.filter(usesExtension).flatMap((spec) => {
    if (hook === null) return [`${spec.id}: ${NO_STACK_EXTENSION_REASON}`]
    return hook.validate(extensionBlocksOf(spec)).map((issue) => `${spec.id}: ${issue}`)
  })
}

function newSecret(): string {
  return randomBytes(32).toString("hex")
}

export function withExtensionSecrets(
  state: StackState,
  declarations: Pick<ExtensionDeclarations, "secrets">,
  mint: () => string = newSecret,
): StackState {
  const current = state.extension.secrets
  const secrets = Object.fromEntries(
    declarations.secrets.map((spec) => [spec.name, { label: spec.label, value: current[spec.name]?.value ?? mint() }]),
  )
  return { ...state, extension: { ...state.extension, secrets: { ...current, ...secrets } } }
}

export function extensionSecretValues(state: StackState): Record<string, string> {
  return Object.fromEntries(Object.entries(state.extension.secrets).map(([name, secret]) => [name, secret.value]))
}

function secretValue(state: StackState, name: string): string {
  const value = state.extension.secrets[name]?.value
  if (value === undefined) throw new Error(`the stack extension secret ${name} has not been created`)
  return value
}

export function extensionDatabaseUrls(
  state: StackState,
  declarations: Pick<ExtensionDeclarations, "databases">,
): Record<string, string> {
  return Object.fromEntries(
    declarations.databases.map((database) => [
      database.name,
      databaseUrl(postgresAdminUrl(state), database.name, {
        name: database.role,
        password: secretValue(state, database.passwordSecret),
      }),
    ]),
  )
}

export function extensionContext(
  view: ExtensionStackView,
  declarations: ExtensionDeclarations,
  tools: ExtensionTools = SYSTEM_TOOLS,
): ExtensionContext {
  const { state } = view
  return {
    repoRoot: view.repoRoot,
    stateDir: view.dir,
    logDir: view.logDir,
    port: state.ports.extension,
    consoleOrigin: `http://127.0.0.1:${state.ports.console}`,
    providerUrl: `http://127.0.0.1:${state.ports.upstream}`,
    redisUrl: redisUrl(state),
    entitlementPublicKeyPem: state.secrets.entitlementPublicKeyPem,
    secrets: extensionSecretValues(state),
    databaseUrls: extensionDatabaseUrls(state, declarations),
    tools,
  }
}

export function sidecarKey(sidecar: ExtensionSidecar): string {
  const env = Object.entries(sidecar.env).sort(([a], [b]) => a.localeCompare(b))
  return createHash("sha256")
    .update(JSON.stringify({ argv: sidecar.argv, cwd: sidecar.cwd, env, marker: sidecar.marker }))
    .digest("hex")
}

export function sidecarHealthUrl(state: StackState, sidecar: ExtensionSidecar): string {
  return `http://127.0.0.1:${state.ports.extension}${sidecar.healthPath}`
}

export function extensionNeedles(state: StackState): { readonly label: string; readonly value: string }[] {
  return Object.values(state.extension.secrets).map((secret) => ({ label: secret.label, value: secret.value }))
}
