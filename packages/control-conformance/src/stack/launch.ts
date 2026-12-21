import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import type { Pack } from "../case/pack"
import { writeClockOffset } from "../engine/launch"
import { conformanceFeatures, TEST_CLOCK_FEATURE } from "./features"
import { childEnv, run, startDetached, type Tracked, waitForHttp } from "./processes"
import { TITLE_MODEL_REF } from "./provision"
import {
  cargoBinaryOutputs,
  executableName,
  markerFeatureProbe,
  verifiedBuild,
  verifiedBuildPath,
} from "./verified-build"
import { databaseUrl, GATEWAY_ROLE, gatewayRolePassword, postgresAdminUrl, redisUrl } from "./services"
import { CONSOLE_DATABASE, CONSOLE_ROLE, gatewayDatabase, type StackState } from "./state"

export const CONSOLE_DIR = join("packages", "admin-console")

export function consoleUrl(state: StackState): string {
  return `http://127.0.0.1:${state.ports.console}`
}

export function gatewayUrl(state: StackState): string {
  return `http://127.0.0.1:${state.ports.gateway}`
}

export type ConsoleTrust = { readonly caFile: string } | null

export function fakeTrustEnv(trust: ConsoleTrust): Record<string, string> {
  if (trust === null) return {}
  return { ENTERPRISE_SSRF_ALLOWLIST_HOSTS: "127.0.0.1", NODE_EXTRA_CA_CERTS: trust.caFile }
}

export const CLOCK_OFFSET_ENV = "ELLMGATE_TEST_CLOCK_OFFSET_FILE"

export function gatewayClockFile(stateDir: string): string {
  return join(stateDir, "clock", "gateway-offset-ms")
}

export function gatewayHasTestClock(cell: Pack.Cell & { readonly manifestPath: string }): boolean {
  return conformanceFeatures(cell.manifestPath, []).includes(TEST_CLOCK_FEATURE)
}

export function consoleClockFile(stateDir: string): string {
  return join(stateDir, "clock", "console-offset-ms")
}

export function consoleEnv(
  state: StackState,
  trust: ConsoleTrust = null,
  clockFile: string | null = null,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const origin = consoleUrl(state)
  return childEnv({
    ADMIN_CONSOLE_DOTENV_DISABLED: "1",
    NODE_ENV: "development",
    ELLMGATE_ENV: "development",
    ELLMGATE_ALLOW_LOCAL_HTTP: "true",
    DATABASE_URL: databaseUrl(postgresAdminUrl(state), CONSOLE_DATABASE, {
      name: CONSOLE_ROLE,
      password: state.secrets.consolePassword,
    }),
    REDIS_URL: redisUrl(state),
    REQUIRE_REDIS_TLS: "false",
    ENCRYPTION_KEY: state.secrets.encryptionKey,
    ADMIN_CONSOLE_URL: origin,
    ORIGIN: origin,
    SECURE_COOKIES: "false",
    PASSWORD_BREACH_LOOKUP: "off",
    CONSOLE_TO_GATEWAY_TOKEN: state.secrets.consoleToGateway,
    GATEWAY_TO_CONSOLE_TOKEN: state.secrets.gatewayToConsole,
    GATEWAY_URL: gatewayUrl(state),
    ACTIVATION_SERVER_URL: `http://127.0.0.1:${state.ports.activation}`,
    ADMIN_SETUP_TOKEN: state.secrets.setupToken,
    ELLMGATE_OUTBOUND_ALLOWLIST: "127.0.0.1",
    APP_NAME: "Conformance Labs",
    ...fakeTrustEnv(trust),
    ...(clockFile === null ? {} : { [CLOCK_OFFSET_ENV]: clockFile }),
    ...extra,
  })
}

export const VITE_BIN = join("node_modules", "vite", "bin", "vite.js")

export function consoleArgv(state: StackState, nodeOnPath: boolean): string[] {
  const vite = ["dev", "--port", String(state.ports.console), "--strictPort", "--host", "127.0.0.1"]
  return nodeOnPath ? ["node", VITE_BIN, ...vite] : ["bun", "--no-env-file", "run", "vite", ...vite]
}

export function consoleMarker(state: StackState): string {
  return `--port ${state.ports.console} --strictPort`
}

export async function startConsole(
  repoRoot: string,
  state: StackState,
  logDir: string,
  trust: ConsoleTrust = null,
  onStarted: (tracked: Tracked) => void = () => undefined,
  clockFile: string | null = null,
  extra: Readonly<Record<string, string>> = {},
): Promise<Tracked> {
  const cwd = join(repoRoot, CONSOLE_DIR)
  const env = {
    ...consoleEnv(state, trust, clockFile, extra),
    ELLMGATE_SVELTEKIT_OUT_DIR: join(dirname(logDir), "svelte-kit"),
  }
  for (const step of [
    ["bun", "--no-env-file", "run", "scripts/startup.ts"],
    ["bun", "--no-env-file", "run", "scripts/generate-favicon-mark.ts"],
    ["bun", "--no-env-file", "run", "scripts/sync-branding-assets.ts"],
  ] as const) {
    const result = run(step, cwd, env)
    if (!result.ok)
      throw new Error(`admin console ${step.slice(3).join(" ")} failed:
${result.output.slice(-2000)}`)
  }
  const tracked = startDetached({
    name: "admin-console",
    argv: consoleArgv(state, Bun.which("node") !== null),
    cwd,
    env,
    logDir,
    marker: consoleMarker(state),
  })
  onStarted(tracked)
  if (!(await waitForHttp(`${consoleUrl(state)}/login`, 240_000, (status) => status < 500, tracked))) {
    throw new Error(`the admin console did not answer within four minutes; see ${join(logDir, "admin-console.log")}`)
  }
  return tracked
}

const LOCKED_BINARY = /Access is denied|Text file busy|being used by another process/i

function targetDir(cell: Pack.Cell & { readonly manifestPath: string }): string {
  return (
    process.env.CONFORMANCE_CARGO_TARGET_DIR ??
    process.env.CARGO_TARGET_DIR ??
    join(dirname(cell.manifestPath), "target")
  )
}

const executable = (name: string): string => executableName(name)

export const GATEWAY_FEATURE_MARKERS: Readonly<Record<string, string>> = {
  [TEST_CLOCK_FEATURE]: CLOCK_OFFSET_ENV,
}

export function gatewayFeatures(cell: Pack.Cell & { readonly manifestPath: string }): string[] {
  return conformanceFeatures(cell.manifestPath, [])
}

export function verifiedGatewayBinary(cell: Pack.Cell & { readonly manifestPath: string }, stateDir: string): string {
  return verifiedBuildPath(stateDir, cell.gateway.bin, gatewayFeatures(cell))
}

export function gatewayBinary(cell: Pack.Cell & { readonly manifestPath: string }): string {
  return join(targetDir(cell), "debug", executable(cell.gateway.bin))
}

export function gatewayBuildArgs(cell: Pack.Cell & { readonly manifestPath: string }): string[] {
  const features = gatewayFeatures(cell)
  return [
    "cargo",
    "build",
    "--locked",
    "--manifest-path",
    cell.manifestPath,
    "--bin",
    cell.gateway.bin,
    ...(features.length === 0 ? [] : ["--features", features.join(",")]),
  ]
}

export function buildGateway(
  cell: Pack.Cell & { readonly manifestPath: string },
  repoRoot: string,
  stateDir: string,
): string {
  return verifiedBuild({
    label: cell.gateway.bin,
    targetBinary: gatewayBinary(cell),
    staleOutputs: () => cargoBinaryOutputs(targetDir(cell), cell.gateway.bin),
    copyTo: verifiedGatewayBinary(cell, stateDir),
    build: () => cargoBuildGateway(cell, repoRoot),
    missingFeatures: markerFeatureProbe(GATEWAY_FEATURE_MARKERS, gatewayFeatures(cell)),
  })
}

function cargoBuildGateway(cell: Pack.Cell & { readonly manifestPath: string }, repoRoot: string): void {
  const result = run(gatewayBuildArgs(cell), repoRoot, childEnv({ CARGO_TARGET_DIR: targetDir(cell) }))
  if (result.ok) return
  if (LOCKED_BINARY.test(result.output)) {
    throw new Error(
      `${gatewayBinary(cell)} is in use by another process (a dev gateway?), so cargo cannot relink it. ` +
        "Stop that process, or set CONFORMANCE_CARGO_TARGET_DIR to build the conformance gateway separately.",
    )
  }
  throw new Error(`cargo build of ${cell.gateway.bin} failed:
${result.output.slice(-4000)}`)
}

function removeStaleCopies(dir: string, keep: string, prefix: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (path === keep || !name.startsWith(prefix)) continue
    try {
      rmSync(path, { force: true })
    } catch {
      continue
    }
  }
}

export function stageGateway(cell: Pack.Cell & { readonly manifestPath: string }, stateDir: string): string {
  const dir = join(stateDir, "bin")
  mkdirSync(dir, { recursive: true })
  const staged = join(dir, executable(`${cell.gateway.bin}-${cell.id}-${Date.now()}`))
  const built = verifiedGatewayBinary(cell, stateDir)
  if (!existsSync(built)) throw new Error(`the ${cell.id} gateway has not been built and verified in this run`)
  copyFileSync(built, staged)
  removeStaleCopies(dir, staged, cell.gateway.bin)
  return staged
}

export const GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS = 15

export function gatewayEnv(
  state: StackState,
  cell: Pack.Cell,
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  return childEnv({
    ELLMGATE_ENV: "development",
    GATEWAY_BIND_ADDR: `127.0.0.1:${state.ports.gateway}`,
    GATEWAY_METRICS_BIND_ADDR: `127.0.0.1:${state.ports.metrics}`,
    GATEWAY_DATABASE_URL: databaseUrl(postgresAdminUrl(state), gatewayDatabase(cell.id), {
      name: GATEWAY_ROLE,
      password: gatewayRolePassword(state),
    }),
    GATEWAY_REDIS_URL: redisUrl(state),
    GATEWAY_ADMIN_CONSOLE_URL: consoleUrl(state),
    GATEWAY_TO_CONSOLE_TOKEN: state.secrets.gatewayToConsole,
    CONSOLE_TO_GATEWAY_TOKEN: state.secrets.consoleToGateway,
    GATEWAY_ENCRYPTION_KEY: state.secrets.gatewayEncryptionKey,
    GATEWAY_ALLOW_INSECURE_OIDC: "true",
    GATEWAY_ALLOW_HTTP_PROVIDER_HOSTS: "true",
    GATEWAY_ALLOW_PRIVATE_PROVIDER_HOSTS: "true",
    GATEWAY_ALLOWED_PROVIDER_HOSTS: "127.0.0.1",
    GATEWAY_ADMIN_STATUS_CACHE_TTL_SEC: "0",
    GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS: String(GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS),
    GATEWAY_LOG_LEVEL: "info",
    GATEWAY_TITLE_MODEL: TITLE_MODEL_REF,
    ...(cell.entitlement ? { GATEWAY_ENTITLEMENT_PUBLIC_KEY_PEM: state.secrets.entitlementPublicKeyPem } : {}),
    ...extra,
  })
}

function gatewayClockEnv(
  stateDir: string,
  state: StackState,
  cell: Pack.Cell & { readonly manifestPath: string },
): Record<string, string> {
  if (!gatewayHasTestClock(cell)) return {}
  const file = gatewayClockFile(stateDir)
  writeClockOffset(file, state.clockOffsetMs)
  return { [CLOCK_OFFSET_ENV]: file }
}

export class GatewayHealthTimeout extends Error {}

export async function startGateway(
  workDir: string,
  state: StackState,
  cell: Pack.Cell & { readonly manifestPath: string },
  extra: Readonly<Record<string, string>>,
  logDir: string,
  onStarted: (tracked: Tracked) => void = () => undefined,
): Promise<Tracked> {
  const staged = stageGateway(cell, workDir)
  const tracked = startDetached({
    name: `gateway-${cell.id}`,
    argv: [staged],
    cwd: workDir,
    env: gatewayEnv(state, cell, { ...extra, ...gatewayClockEnv(workDir, state, cell) }),
    logDir,
    marker: basename(staged),
  })
  onStarted(tracked)
  if (!(await waitForHttp(`${gatewayUrl(state)}/health`, 120_000, (status) => status === 200, tracked))) {
    throw new GatewayHealthTimeout(
      `the ${cell.id} gateway did not become healthy; see ${join(logDir, `gateway-${cell.id}.log`)}`,
    )
  }
  await settleGatewayReadiness(gatewayUrl(state), tracked)
  return tracked
}

export const GATEWAY_READY_GRACE_MS = 20_000

export async function settleGatewayReadiness(
  base: string,
  tracked: Tracked,
  wait: typeof waitForHttp = waitForHttp,
): Promise<boolean> {
  return wait(`${base}/ready`, GATEWAY_READY_GRACE_MS, (status) => status === 200, tracked)
}

export type ServeRole = "upstream" | "relay" | "activation" | "mcp" | "web" | "idp"

export function serveMarker(role: ServeRole, port: number): string {
  return `serve.ts ${role} --port ${port}`
}

export function startServe(
  repoRoot: string,
  role: ServeRole,
  port: number,
  extra: Readonly<Record<string, string>>,
  logDir: string,
): Tracked {
  const script = join(repoRoot, "packages", "control-conformance", "src", "stack", "serve.ts")
  return startDetached({
    name: role,
    argv: ["bun", "--no-env-file", script, role, "--port", String(port)],
    cwd: repoRoot,
    env: childEnv({ CONFORMANCE_SERVE_PORT: String(port), ...extra }),
    logDir,
    marker: serveMarker(role, port),
  })
}
