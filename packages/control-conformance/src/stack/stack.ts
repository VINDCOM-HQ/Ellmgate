import { engineHasTestClock } from "./clock-drivers"
import { deviceOutageEnv, deviceOutageFile, setDeviceOutage } from "./device-outage"
import { rotateRecoveryKey, sheetFromSetup } from "./recovery-key"
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Pack } from "../case/pack"
import { localDbHooksFor } from "./db-hooks"
import { type EngineCaller, EngineSignInRefused, signInEngine } from "../engine/client"
import { enrolEngine } from "../engine/enrol"
import { buildEngineHelpers } from "../engine/helpers"
import {
  buildEngine,
  engineTargetDir,
  type EngineProfile,
  engineProfile,
  principalAccountEnv,
  refuseEnrolledMachine,
  startEngine,
  writeClockOffset,
} from "../engine/launch"
import {
  ENGINE_CLIENT_ID,
  ENGINE_SCOPE,
  refreshTokens,
  signInTokens,
  WEBUI_CLIENT_ID,
  WEBUI_SCOPE,
} from "../webui/sign-in"
import { type HeldToken, type OwnerClient, OwnerTokens, tokenExpiry } from "./owner-tokens"
import { loopbackSource } from "./loopback-http"
import { ConsoleClient, type CookieJar, OWNER_EMAIL, OWNER_PROBE_PATH } from "./console-client"
import { SignInLimitError } from "./sign-in-limit"
import { ensureFakeTls, tlsPaths } from "../fakes/tls"
import { type EngineFixture, fixtureEnv, fixtureKey, NO_FIXTURE, writeEngineFixture } from "../engine/fixture"
import {
  buildGateway,
  consoleClockFile,
  type ConsoleTrust,
  consoleUrl,
  gatewayUrl,
  type ServeRole,
  startConsole,
  startGateway,
  startServe,
} from "./launch"
import { gatewayTrustEnv, readDeploymentIdentity } from "./gateway-trust"
import { loadBotLane } from "../bot/lane"
import { botLaneEnvironment } from "../bot/runtime"
import { removeMachineLaneContainer } from "../engine/machine-session"
import { busyPortMessage, type PortRole, portFree } from "./ports"
import { loadStackExtension, type StackExtensionHook } from "../extension/hook"
import {
  extensionContext,
  requireExtension,
  sidecarHealthUrl,
  sidecarKey,
  withExtensionSecrets,
} from "../extension/runtime"
import { enterpriseContributions } from "../case/pack"
import { commandLine, owns, startDetached, stopTracked, type Tracked, waitForHttp } from "./processes"
import {
  deploymentTenant,
  dropHarnessDatabases,
  ensureContainers,
  ensureDatabases,
  ensureOwnedDatabase,
  postgresAdminUrl,
  removeContainers,
  waitForPostgres,
} from "./services"
import {
  clearState,
  CONSOLE_DATABASE,
  fakeMcpSecret,
  freshState,
  layoutFor,
  gatewayDatabase,
  loadState,
  type OwnerCredentials,
  saveState,
  stateDir,
  type StackState,
} from "./state"
import { ensureWebCategoryFixture, webCategoryFixtureEnv } from "./web-category-fixture"

export type Cell = Pack.Cell & { readonly manifestPath: string; readonly engineManifestPath: string }

export type Stack = {
  readonly repoRoot: string
  readonly dir: string
  readonly logDir: string
  readonly built: Set<string>
  readonly engines: Map<string, EngineCaller>
  readonly engineIdentity: Map<string, string>
  readonly engineLaunches: Map<string, EngineLaunch>
  state: StackState
  anchor: string | null
  extension: StackExtensionHook | null
  readonly ownerTokens: OwnerTokens
}

export type EngineLaunch = {
  readonly profile: EngineProfile
  readonly identity: EngineIdentity
  readonly signedInOffsetMs: number
  readonly signedInUntilMs: number | null
}

export const ENGINE_SIGN_IN_HEADROOM_MS = 15 * 60_000

export function needsFreshSignIn(launch: EngineLaunch | undefined, clockOffsetMs: number, stackNowMs: number): boolean {
  if (launch === undefined) return false
  if (launch.signedInOffsetMs !== clockOffsetMs) return true
  return launch.signedInUntilMs !== null && launch.signedInUntilMs - stackNowMs < ENGINE_SIGN_IN_HEADROOM_MS
}

export type HandedIdentity = { readonly identity: EngineIdentity; readonly lastExpiryMs: () => number | null }

export function withHeadroom(identity: EngineIdentity, stackNowMs: () => number): HandedIdentity {
  const handed: { expiry: number | null } = { expiry: null }
  const note = (bearer: string): string => {
    handed.expiry = tokenExpiry(bearer)
    return bearer
  }
  const roomLeft = (bearer: string): boolean => {
    const expiry = tokenExpiry(bearer)
    return expiry === null || expiry - stackNowMs() >= ENGINE_SIGN_IN_HEADROOM_MS
  }
  const bearer = async (): Promise<string> => {
    const held = await identity.bearer()
    if (identity.refreshed === undefined || roomLeft(held)) return note(held)
    return note((await identity.refreshed()) ?? held)
  }
  const refreshed =
    identity.refreshed === undefined
      ? undefined
      : async (): Promise<string | null> => {
          const renewed = await identity.refreshed?.()
          return renewed === null || renewed === undefined ? null : note(renewed)
        }
  return {
    identity: { ...identity, bearer, ...(refreshed === undefined ? {} : { refreshed }) },
    lastExpiryMs: () => handed.expiry,
  }
}

function stackNow(stack: Pick<Stack, "state">): number {
  return Date.now() + stack.state.clockOffsetMs
}

export type Fake = "mcp" | "web" | "idp"

type Role = ServeRole | "console" | "gateway" | "engine" | "extension"

const SERVE_ROLES = ["upstream", "relay", "activation"] as const
const FAKE_ROLES: readonly Fake[] = ["mcp", "web", "idp"]
const ALL_ROLES: readonly Role[] = [...SERVE_ROLES, ...FAKE_ROLES, "extension", "console", "gateway", "engine"]

function isRole(name: string): name is Role {
  return ALL_ROLES.some((role) => role === name)
}

function portOf(state: StackState, role: Role): number {
  return state.ports[role]
}

function tracked(state: StackState, role: Role): Tracked | null {
  return state.processes[role] ?? null
}

function running(state: StackState, role: Role): boolean {
  const entry = tracked(state, role)
  return entry !== null && owns(entry, commandLine(entry.pid))
}

function remember(stack: Stack, role: Role, entry: Tracked): void {
  stack.state = { ...stack.state, processes: { ...stack.state.processes, [role]: entry } }
  saveState(stack.dir, stack.state)
}

function forget(stack: Stack, role: Role): void {
  const rest = Object.fromEntries(Object.entries(stack.state.processes).filter(([name]) => name !== role))
  stack.state = { ...stack.state, processes: rest }
  saveState(stack.dir, stack.state)
}

async function stopRole(stack: Stack, role: Role): Promise<void> {
  const entry = tracked(stack.state, role)
  if (entry === null) return
  await stopTracked(entry, portOf(stack.state, role))
  forget(stack, role)
}

async function retireUnknownProcesses(stack: Stack): Promise<void> {
  for (const [name, entry] of Object.entries(stack.state.processes)) {
    if (isRole(name)) continue
    await stopTracked(entry, null)
    const rest = Object.fromEntries(Object.entries(stack.state.processes).filter(([other]) => other !== name))
    stack.state = { ...stack.state, processes: rest }
    saveState(stack.dir, stack.state)
  }
}

async function claimPort(stack: Stack, role: PortRole): Promise<void> {
  const port = stack.state.ports[role]
  if (!(await portFree(port))) throw new Error(busyPortMessage(role, port))
}

function serveEnv(stack: Stack, role: ServeRole): Record<string, string> {
  const { state, repoRoot } = stack
  if (role === "idp") {
    const tls = ensureFakeTls(stack.dir)
    return {
      CONFORMANCE_CONTROL_TOKEN: state.secrets.controlToken,
      CONFORMANCE_TLS_CERT: tls.cert,
      CONFORMANCE_TLS_KEY: tls.key,
      CONFORMANCE_CLOCK_OFFSET_FILE: consoleClockFile(stack.dir),
    }
  }
  if (role === "mcp") {
    const tls = ensureFakeTls(stack.dir)
    return {
      CONFORMANCE_CONTROL_TOKEN: state.secrets.controlToken,
      CONFORMANCE_MCP_SECRET: fakeMcpSecret(state),
      CONFORMANCE_TLS_CERT: tls.cert,
      CONFORMANCE_TLS_KEY: tls.key,
    }
  }
  if (role !== "activation") return { CONFORMANCE_CONTROL_TOKEN: state.secrets.controlToken }
  return {
    CONFORMANCE_REPO_ROOT: repoRoot,
    CONFORMANCE_ENTITLEMENT_PRIVATE_KEY: state.secrets.entitlementPrivateKeyPem,
    CONFORMANCE_ACTIVATION_TENANTS_FILE: join(stack.dir, "activation-tenants.json"),
    CONFORMANCE_ENTITLEMENT_GRANTS: entitlementGrants(repoRoot),
  }
}

function probeUrl(role: ServeRole, port: number): string {
  if (role === "activation") return `http://127.0.0.1:${port}/api/v1/license/status`
  if (role === "mcp" || role === "idp") return `https://127.0.0.1:${port}/__control/journal`
  return `http://127.0.0.1:${port}/__control/journal`
}

async function ensureServe(stack: Stack, role: ServeRole): Promise<void> {
  if (running(stack.state, role)) return
  await stopRole(stack, role)
  await claimPort(stack, role)
  const port = portOf(stack.state, role)
  const entry = startServe(stack.repoRoot, role, port, serveEnv(stack, role), stack.logDir)
  remember(stack, role, entry)
  const ca = role === "mcp" || role === "idp" ? tlsPaths(stack.dir).ca : null
  if (!(await waitForHttp(probeUrl(role, port), 30_000, (status) => status < 500, entry, ca))) {
    throw new Error(`the ${role} server did not start; see ${stack.logDir}`)
  }
}

const OWNER_CLIENTS: Readonly<Record<OwnerClient, { readonly clientId: string; readonly scope: string }>> = {
  webui: { clientId: WEBUI_CLIENT_ID, scope: WEBUI_SCOPE },
  engine: { clientId: ENGINE_CLIENT_ID, scope: ENGINE_SCOPE },
}

export function ownerSource(dir: string, client: OwnerClient): string | null {
  return client === "engine" ? loopbackSource(`owner-app:${dir}`) : null
}

export function heldOwnerTokens(credentials: OwnerCredentials): Partial<Record<OwnerClient, HeldToken>> {
  return Object.fromEntries(
    (["webui", "engine"] as const).flatMap((client) => {
      const token = credentials[client]
      return token === null ? [] : [[client, token]]
    }),
  )
}

export function keepOwnerCredentials(stack: Pick<Stack, "dir" | "state">, change: Partial<OwnerCredentials>): void {
  stack.state = { ...stack.state, ownerCredentials: { ...stack.state.ownerCredentials, ...change } }
  saveState(stack.dir, stack.state)
}

export async function openStack(repoRoot: string): Promise<Stack> {
  const dir = stateDir(repoRoot)
  const state = loadState(dir) ?? freshState(process.env, await layoutFor(dir, process.env, portFree))
  const stack: Stack = {
    repoRoot,
    dir,
    logDir: join(dir, "logs"),
    built: new Set(),
    engines: new Map(),
    engineIdentity: new Map(),
    engineLaunches: new Map(),
    state,
    anchor: null,
    extension: null,
    ownerTokens: new OwnerTokens({
      now: () => Date.now() + stack.state.clockOffsetMs,
      initial: heldOwnerTokens(state.ownerCredentials),
      onChange: (client, token) => keepOwnerCredentials(stack, { [client]: token }),
      signIn: (client) =>
        signInTokens(
          consoleUrl(stack.state),
          OWNER_CLIENTS[client],
          OWNER_EMAIL,
          stack.state.secrets.ownerPassword,
          ownerSource(dir, client),
        ),
      refresh: (client, refreshToken) =>
        refreshTokens(consoleUrl(stack.state), OWNER_CLIENTS[client], refreshToken, ownerSource(dir, client)),
    }),
  }
  return stack
}

function entitlementGrants(repoRoot: string): string {
  return JSON.stringify(enterpriseContributions(repoRoot).entitlement)
}

export const SERVE_SOURCE_DIRS = ["upstream", "activation", "fakes", "case"] as const

function serveSourceHash(repoRoot: string): string {
  const hash = createHash("sha256")
  const roots = SERVE_SOURCE_DIRS.map((dir) => join(import.meta.dir, "..", dir))
  const files = [
    ...roots.flatMap((root) =>
      readdirSync(root)
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
        .map((name) => join(root, name)),
    ),
    join(import.meta.dir, "serve.ts"),
    join(import.meta.dir, "launch.ts"),
  ]
  for (const file of files.sort()) hash.update(readFileSync(file))
  hash.update(entitlementGrants(repoRoot))
  return hash.digest("hex")
}

async function restartStaleServers(stack: Stack): Promise<void> {
  const current = serveSourceHash(stack.repoRoot)
  if (stack.state.serveHash === current) return
  for (const role of [...SERVE_ROLES, ...FAKE_ROLES]) await stopRole(stack, role)
  stack.state = { ...stack.state, serveHash: current }
  saveState(stack.dir, stack.state)
}

export type UpOptions = { readonly fakes: readonly Fake[]; readonly extension?: boolean }

export function needsFakeTls(fakes: readonly Fake[]): boolean {
  return fakes.includes("mcp") || fakes.includes("idp")
}

function consoleTrust(stack: Stack, fakes: readonly Fake[]): ConsoleTrust {
  return needsFakeTls(fakes) ? { caFile: tlsPaths(stack.dir).ca } : null
}

async function renewFakeTls(stack: Stack, fakes: readonly Fake[]): Promise<void> {
  if (!needsFakeTls(fakes) || !ensureFakeTls(stack.dir).renewed) return
  await stopRole(stack, "mcp")
  await stopRole(stack, "idp")
  stack.state = { ...stack.state, consoleTrustsFakes: false }
  saveState(stack.dir, stack.state)
}

function consoleCurrent(stack: Stack, trusts: boolean, extended: boolean): boolean {
  const { state } = stack
  return (
    running(state, "console") &&
    state.consoleTrustsFakes === trusts &&
    state.consoleClock &&
    state.consoleDeviceOutage &&
    state.extension.console === extended
  )
}

function withExtension(stack: Stack, change: Partial<StackState["extension"]>): void {
  stack.state = { ...stack.state, extension: { ...stack.state.extension, ...change } }
  saveState(stack.dir, stack.state)
}

async function ensureConsole(stack: Stack, fakes: readonly Fake[], hook: StackExtensionHook | null): Promise<void> {
  const trusts = needsFakeTls(fakes)
  const extended = hook !== null
  if (consoleCurrent(stack, trusts, extended)) return
  await stopRole(stack, "console")
  stack.state = {
    ...stack.state,
    consoleTrustsFakes: false,
    consoleClock: false,
    consoleDeviceOutage: false,
    extension: { ...stack.state.extension, console: false },
  }
  await claimPort(stack, "console")
  const clockFile = consoleClockFile(stack.dir)
  writeClockOffset(clockFile, stack.state.clockOffsetMs)
  setDeviceOutage(deviceOutageFile(stack.dir), "up")
  ensureWebCategoryFixture(stack.dir)
  await startConsole(
    stack.repoRoot,
    stack.state,
    stack.logDir,
    consoleTrust(stack, fakes),
    (entry) => remember(stack, "console", entry),
    clockFile,
    {
      ...deviceOutageEnv(stack.dir),
      ...webCategoryFixtureEnv(stack.dir).console,
      ...(hook === null ? {} : hook.consoleEnv(extensionContext(stack, hook))),
    },
  )
  stack.state = {
    ...stack.state,
    consoleTrustsFakes: trusts,
    consoleClock: true,
    consoleDeviceOutage: true,
    extension: { ...stack.state.extension, console: extended },
  }
  saveState(stack.dir, stack.state)
}

async function ensureExtensionDatabases(stack: Stack, hook: StackExtensionHook): Promise<void> {
  const context = extensionContext(stack, hook)
  for (const database of hook.databases) {
    const password = context.secrets[database.passwordSecret]
    if (password === undefined) throw new Error(`the stack extension secret ${database.passwordSecret} is missing`)
    await ensureOwnedDatabase(stack.state, { ...database, password })
    const known = stack.state.extension.databases.filter((owned) => owned.name !== database.name)
    withExtension(stack, { databases: [...known, { name: database.name, role: database.role }] })
  }
}

async function ensureSidecar(stack: Stack, hook: StackExtensionHook): Promise<void> {
  const tenant = await deploymentTenant(stack.state)
  if (tenant === null) throw new Error("the deployment tenant does not exist yet, so the stack extension cannot start")
  const sidecar = hook.sidecar(extensionContext(stack, hook), tenant.id)
  const key = sidecarKey(sidecar)
  if (running(stack.state, "extension") && stack.state.extension.sidecarKey === key) return
  await stopRole(stack, "extension")
  withExtension(stack, { sidecarKey: null })
  await claimPort(stack, "extension")
  const entry = startDetached({ ...sidecar, logDir: stack.logDir })
  remember(stack, "extension", entry)
  const healthy = await waitForHttp(
    sidecarHealthUrl(stack.state, sidecar),
    sidecar.startTimeoutMs,
    (status) => status === 200,
    entry,
  )
  if (!healthy)
    throw new Error(`${sidecar.title} did not become healthy; see ${join(stack.logDir, `${sidecar.name}.log`)}`)
  withExtension(stack, { sidecarKey: key })
}

async function stopSidecar(stack: Stack): Promise<void> {
  await stopRole(stack, "extension")
  withExtension(stack, { sidecarKey: null })
}

async function loadExtension(stack: Stack, wanted: boolean): Promise<StackExtensionHook | null> {
  if (!wanted) return null
  const hook = requireExtension(await loadStackExtension(stack.repoRoot))
  stack.state = withExtensionSecrets(stack.state, hook)
  saveState(stack.dir, stack.state)
  return hook
}

export async function up(
  stack: Stack,
  cells: readonly Cell[],
  options: UpOptions = { fakes: [] },
): Promise<ConsoleClient> {
  saveState(stack.dir, stack.state)
  await retireUnknownProcesses(stack)
  await restartStaleServers(stack)
  await ensureContainers(stack.state, stack.repoRoot)
  await waitForPostgres(postgresAdminUrl(stack.state), 60_000)
  const hook = await loadExtension(stack, options.extension ?? false)
  stack.extension = hook
  const gatewayDatabases = cells.map((cell) => gatewayDatabase(cell.id))
  await ensureDatabases(stack.state, gatewayDatabases)
  if (hook !== null) await ensureExtensionDatabases(stack, hook)
  for (const database of gatewayDatabases) await localDbHooksFor(stack.repoRoot, stack.state, database)
  for (const role of SERVE_ROLES) await ensureServe(stack, role)
  await renewFakeTls(stack, options.fakes)
  for (const role of options.fakes) await ensureServe(stack, role)
  if (hook === null) await stopSidecar(stack)
  await ensureConsole(stack, options.fakes, hook)
  const client = await signIn(stack)
  stack.anchor = (await readDeploymentIdentity(client)).pinnedKey
  if (hook !== null) await ensureSidecar(stack, hook)
  return client
}

function keepRecoveryKey(stack: Stack, sheet: string | null): void {
  if (sheet === null) return
  stack.state = { ...stack.state, secrets: { ...stack.state.secrets, recoveryKey: sheet } }
  saveState(stack.dir, stack.state)
}

export async function rotateStackRecoveryKey(stack: Stack, client: ConsoleClient): Promise<string> {
  const rotated = await rotateRecoveryKey({
    client,
    stored: stack.state.secrets.recoveryKey,
    ownerPassword: stack.state.secrets.ownerPassword,
  })
  keepRecoveryKey(stack, rotated.sheet)
  return rotated.kid
}

const SIGN_IN_ATTEMPTS = 3
const SIGN_IN_RETRY_MS = 3000

function ownerConsoleClient(stack: Pick<Stack, "dir" | "state">, cookies: CookieJar = {}): ConsoleClient {
  return new ConsoleClient(consoleUrl(stack.state), null, {
    cookies,
    onCookies: (jar) => keepOwnerCredentials(stack, { consoleCookies: jar }),
  })
}

export async function resumedOwnerSession(stack: Pick<Stack, "dir" | "state">): Promise<ConsoleClient | null> {
  const saved = stack.state.ownerCredentials.consoleCookies
  if (Object.keys(saved).length === 0) return null
  const client = ownerConsoleClient(stack, saved)
  if (client.signedIn && (await client.call("GET", OWNER_PROBE_PATH)).status === 200) return client
  keepOwnerCredentials(stack, { consoleCookies: {} })
  return null
}

async function signInOnce(stack: Stack): Promise<ConsoleClient> {
  const resumed = await resumedOwnerSession(stack).catch(() => null)
  if (resumed !== null) return resumed
  const client = ownerConsoleClient(stack)
  const tenant = await deploymentTenant(stack.state)
  if (tenant === null || !(await client.signIn(stack.state.secrets.ownerPassword))) {
    const result = await client.setup(stack.state.secrets.setupToken, stack.state.secrets.ownerPassword)
    if (result.status >= 300 && !(await client.signIn(stack.state.secrets.ownerPassword))) {
      throw new Error(`first-run setup failed with ${result.status}`)
    }
    keepRecoveryKey(stack, sheetFromSetup(result.body))
  }
  if (!client.signedIn) throw new Error("could not sign in to the conformance console")
  return client
}

async function signIn(stack: Stack, attempt = 1): Promise<ConsoleClient> {
  try {
    return await signInOnce(stack)
  } catch (error) {
    if (attempt >= SIGN_IN_ATTEMPTS || error instanceof SignInLimitError) throw error
    await Bun.sleep(SIGN_IN_RETRY_MS)
    return signIn(stack, attempt + 1)
  }
}

export async function useGateway(stack: Stack, cell: Cell, caseEnv: Readonly<Record<string, string>>): Promise<void> {
  ensureWebCategoryFixture(stack.dir)
  const env = { ...webCategoryFixtureEnv(stack.dir).gateway, ...caseEnv, ...gatewayTrustEnv(stack.anchor, caseEnv) }
  const envKey = `${cell.id}:${JSON.stringify(Object.entries(env).sort())}`
  const fresh = stack.built.has(cell.id)
  if (fresh && stack.state.gatewayEnvKey === envKey && running(stack.state, "gateway")) return
  if (stack.state.gatewayEnvKey !== null) forgetGatewayEnv(stack)
  await stopRole(stack, "gateway")
  if (!fresh) {
    buildGateway(cell, stack.repoRoot, stack.dir)
    stack.built.add(cell.id)
  }
  await claimPort(stack, "gateway")
  await claimPort(stack, "metrics")
  await startGateway(stack.dir, stack.state, cell, env, stack.logDir, (entry) => remember(stack, "gateway", entry))
  stack.state = { ...stack.state, gatewayCell: cell.id, gatewayEnvKey: envKey }
  saveState(stack.dir, stack.state)
}

export function forgetGatewayEnv(stack: Stack): void {
  stack.state = { ...stack.state, gatewayEnvKey: null }
  saveState(stack.dir, stack.state)
}

export type EngineIdentity = {
  readonly name: string
  readonly bearer: () => Promise<string>
  readonly refreshed?: () => Promise<string | null>
  readonly forget?: () => void
}

export function ownerIdentity(stack: Pick<Stack, "ownerTokens">): EngineIdentity {
  return {
    name: OWNER_IDENTITY,
    bearer: () => stack.ownerTokens.token("engine"),
    refreshed: () => stack.ownerTokens.refreshed("engine"),
    forget: () => stack.ownerTokens.forget("engine"),
  }
}

async function signedInWith(
  caller: EngineCaller,
  bearer: string | null,
  signIn: (caller: EngineCaller, bearer: string) => Promise<void>,
): Promise<boolean> {
  if (bearer === null) return false
  try {
    await signIn(caller, bearer)
    return true
  } catch (error) {
    if (error instanceof SignInLimitError) throw error
    return false
  }
}

export async function signInEngineAs(
  caller: EngineCaller,
  identity: EngineIdentity,
  signIn: (caller: EngineCaller, bearer: string) => Promise<void> = signInEngine,
): Promise<void> {
  if (identity.forget === undefined) return signIn(caller, await identity.bearer())
  if (await signedInWith(caller, await identity.bearer(), signIn)) return
  if (await signedInWith(caller, (await identity.refreshed?.()) ?? null, signIn)) return
  identity.forget()
  await signIn(caller, await identity.bearer())
}

const HELPERS_BUILT = "engine-helpers"

export function ensureEngineHelpers(stack: Stack, cell: Cell): void {
  if (stack.built.has(HELPERS_BUILT)) return
  buildEngineHelpers({ repoRoot: stack.repoRoot, stateDir: stack.dir, targetDir: engineTargetDir(cell, stack.dir) })
  stack.built.add(HELPERS_BUILT)
}

export async function useEngineAs(
  stack: Stack,
  cell: Cell,
  client: ConsoleClient,
  identity: EngineIdentity,
  fixture: EngineFixture = NO_FIXTURE,
): Promise<EngineCaller> {
  const existing = stack.engines.get(cell.id)
  const current = running(stack.state, "engine") ? stack.engineIdentity.get(cell.id) : undefined
  const wanted = `${identity.name}|${fixtureKey(fixture)}`
  if (existing === undefined || current !== wanted) return startEngineAs(stack, cell, client, identity, fixture)
  const launch = stack.engineLaunches.get(cell.id)
  if (launch !== undefined && needsFreshSignIn(launch, stack.state.clockOffsetMs, stackNow(stack)))
    await signInAgain(stack, cell, existing, launch)
  return existing
}

async function signInAgain(stack: Stack, cell: Cell, caller: EngineCaller, launch: EngineLaunch): Promise<void> {
  const configRoutesDown = existsSync(deviceOutageFile(stack.dir))
  const handed = withHeadroom(launch.identity, () => stackNow(stack))
  await signInEngineAs(caller, handed.identity, (engine, bearer) =>
    signInEngine(engine, bearer, { interactive: true, configRoutesDown }),
  )
  stack.engineLaunches.set(cell.id, {
    ...launch,
    signedInOffsetMs: stack.state.clockOffsetMs,
    signedInUntilMs: handed.lastExpiryMs(),
  })
}

export function useEngine(stack: Stack, cell: Cell, client: ConsoleClient): Promise<EngineCaller> {
  return useEngineAs(stack, cell, client, ownerIdentity(stack))
}

async function startEngineAs(
  stack: Stack,
  cell: Cell,
  client: ConsoleClient,
  identity: EngineIdentity,
  fixture: EngineFixture,
): Promise<EngineCaller> {
  stack.engines.clear()
  stack.engineIdentity.clear()
  stack.engineLaunches.clear()
  await stopRole(stack, "engine")
  refuseEnrolledMachine(stack.repoRoot)
  if (!stack.built.has(`engine:${cell.id}`)) {
    buildEngine(cell, stack.repoRoot, stack.dir)
    stack.built.add(`engine:${cell.id}`)
  }
  const deployment = await readDeploymentIdentity(client)
  const profile = engineProfile({
    stateDir: stack.dir,
    cellId: cell.id,
    consoleUrl: consoleUrl(stack.state),
    gatewayUrl: gatewayUrl(stack.state),
    trustAnchor: deployment.pinnedKey,
    clockOffsetMs: stack.state.clockOffsetMs,
    requireTestClock: engineHasTestClock(cell),
  })
  const home = join(profile.root, "home")
  writeEngineFixture(home, fixture)
  const account = identity.name === OWNER_IDENTITY ? {} : principalAccountEnv(identity.name)
  const launched = { ...profile, env: { ...profile.env, ...account, ...fixtureEnv(home, fixture, process.env) } }
  const caller = await launchEngine(stack, cell, launched)
  await enrolEngine(caller, client, `conformance engine ${cell.id}`)
  const handed = withHeadroom(identity, () => stackNow(stack))
  const signedIn = await signedInOrRefused(caller, handed.identity)
  stack.engines.set(cell.id, signedIn)
  stack.engineIdentity.set(cell.id, `${identity.name}|${fixtureKey(fixture)}`)
  stack.engineLaunches.set(cell.id, {
    profile: launched,
    identity,
    signedInOffsetMs: stack.state.clockOffsetMs,
    signedInUntilMs: handed.lastExpiryMs(),
  })
  return signedIn
}

export async function signedInOrRefused(
  caller: EngineCaller,
  identity: EngineIdentity,
  signIn: (caller: EngineCaller, identity: EngineIdentity) => Promise<void> = signInEngineAs,
): Promise<EngineCaller> {
  try {
    await signIn(caller, identity)
    return caller
  } catch (error) {
    if (identity.forget !== undefined || !(error instanceof EngineSignInRefused)) throw error
    return { ...caller, signInRefusal: error.refusal }
  }
}

async function launchEngine(stack: Stack, cell: Cell, profile: EngineProfile): Promise<EngineCaller> {
  const port = stack.state.ports.engine
  await claimPort(stack, "engine")
  await startEngine({
    cell,
    profile,
    port,
    binDir: join(stack.dir, "bin"),
    stateDir: stack.dir,
    logDir: stack.logDir,
    onStarted: (tracked) => remember(stack, "engine", tracked),
  })
  return { url: `http://127.0.0.1:${port}`, password: profile.password, workspace: profile.workspace }
}

export async function restartEngine(stack: Stack, cell: Cell): Promise<EngineCaller> {
  const launch = stack.engineLaunches.get(cell.id)
  if (launch === undefined || !stack.engines.has(cell.id))
    throw new Error("no engine is running in this cell to restart")
  stack.engines.delete(cell.id)
  await stopRole(stack, "engine")
  const caller = await launchEngine(stack, cell, launch.profile)
  await signInAgain(stack, cell, caller, launch)
  stack.engines.set(cell.id, caller)
  return caller
}

export function status(stack: Stack): Record<string, boolean> {
  return Object.fromEntries(
    ALL_ROLES.filter((role) => tracked(stack.state, role) !== null).map((role) => [role, running(stack.state, role)]),
  )
}

export async function down(stack: Stack, cells: readonly Cell[]): Promise<void> {
  const botLane = await loadBotLane(stack.repoRoot)
  if (botLane !== null) await botLane.down(botLaneEnvironment(stack, false))
  removeMachineLaneContainer(stack.dir)
  await retireUnknownProcesses(stack)
  for (const role of ALL_ROLES) await stopRole(stack, role)
  if (stack.state.external.postgresAdminUrl !== null) {
    await dropHarnessDatabases(stack.state, {
      gateway: cells.map((cell) => gatewayDatabase(cell.id)),
      owned: stack.state.extension.databases,
    })
  }
  removeContainers(stack.state, stack.repoRoot)
  clearState(stack.dir)
}

export const OWNER_IDENTITY = "owner"

export { CONSOLE_DATABASE, gatewayUrl }
