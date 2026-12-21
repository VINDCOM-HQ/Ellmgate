import { createHash, randomBytes } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import { ManagedPaths } from "@vindcom/platform-core/config/managed-paths"
import type { Pack } from "../case/pack"
import { conformanceFeatures } from "../stack/features"
import { childEnv, run, startDetached, type Tracked, waitForHttp } from "../stack/processes"
import { buildEngineHelpers, stageHelpers } from "./helpers"
import {
  cargoBinaryOutputs,
  executableName,
  type GuardEnv,
  guardFeatureProbe,
  type MissingFeatures,
  verifiedBuild,
  verifiedBuildPath,
} from "../stack/verified-build"

export type EngineCell = Pack.Cell & { readonly engineManifestPath: string }

export const ENGINE_HEALTH_PATH = "/api/v1/system/health"

const LOCKED_BINARY = /Access is denied|Text file busy|being used by another process/i

export function engineTargetDir(cell: EngineCell, stateDir: string): string {
  return targetDir(cell, stateDir)
}

function targetDir(cell: EngineCell, stateDir: string): string {
  const shared =
    process.env.CI === "true" ? join(dirname(cell.engineManifestPath), "target") : join(stateDir, "cargo-target")
  return process.env.CONFORMANCE_CARGO_TARGET_DIR ?? process.env.CARGO_TARGET_DIR ?? shared
}

const executable = (name: string): string => executableName(name)

export function engineBinary(cell: EngineCell, stateDir: string): string {
  return join(targetDir(cell, stateDir), "debug", executable(cell.engine.bin))
}

export function engineFeatures(cell: EngineCell): string[] {
  return conformanceFeatures(cell.engineManifestPath, cell.engine.features, cell.engine.package)
}

export function verifiedEngineBinary(cell: EngineCell, stateDir: string): string {
  return verifiedBuildPath(stateDir, cell.engine.bin, engineFeatures(cell))
}

export const ENGINE_FEATURE_GUARDS: Readonly<Record<string, GuardEnv>> = {
  "test-clock": (dir) => ({
    ELLMGATE_REQUIRE_TEST_CLOCK: "1",
    ELLMGATE_TEST_CLOCK_OFFSET_FILE: join(dir, "test-clock-offset-ms"),
  }),
  "insecure-test-storage": (dir) => ({
    ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE: "1",
    ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR: join(dir, "keys"),
  }),
}

export function probeHome(dir: string): Record<string, string> {
  return {
    ELLMGATE_TEST_HOME: dir,
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: join(dir, "localappdata"),
    APPDATA: join(dir, "appdata"),
    XDG_DATA_HOME: join(dir, "data"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_CACHE_HOME: join(dir, "cache"),
    XDG_STATE_HOME: join(dir, "state"),
    ELLMGATE_LOG_DIR: join(dir, "logs"),
  }
}

export function engineFeatureProbe(cell: EngineCell, stateDir: string): MissingFeatures {
  return guardFeatureProbe({
    guards: ENGINE_FEATURE_GUARDS,
    wanted: engineFeatures(cell),
    probeDir: join(stateDir, "builds", "probe"),
    args: ["--version"],
    homeEnv: probeHome,
  })
}

export function machineEnrolmentPaths(platform: NodeJS.Platform, programData: string): readonly string[] {
  if (platform === "win32") return [join(programData, "ellmgate", "Machine", "enrollment-record.json")]
  if (platform === "darwin") {
    return [
      "/Library/Managed Preferences/com.ellmgate.enrollment.plist",
      "/Library/Application Support/ellmgate/enrollment.json",
      "/Library/Application Support/ellmgate/enrollment-record.json",
    ]
  }
  return ["/etc/ellmgate/enrollment.json", "/etc/ellmgate/enrollment-record.json"]
}

function windowsMachinePolicy(repoRoot: string): boolean {
  return process.platform === "win32" && run(["reg", "query", "HKLM\\SOFTWARE\\Policies\\Ellmgate"], repoRoot).ok
}

export function refuseEnrolledMachine(repoRoot: string): void {
  const found = machineEnrolmentPaths(process.platform, process.env.ProgramData ?? "C:\\ProgramData").filter((path) =>
    existsSync(path),
  )
  const policy = windowsMachinePolicy(repoRoot) ? ["HKLM\\SOFTWARE\\Policies\\Ellmgate"] : []
  if (found.length + policy.length === 0) return
  throw new Error(
    `this machine is enrolled in an Ellmgate deployment (${[...policy, ...found].join(", ")}), which the engine trusts ahead of the conformance console. ` +
      "The engine surface does not run here, so it never contacts that console; run it on a machine without Ellmgate enrolment, or in CI.",
  )
}

export function engineBuildArgs(cell: EngineCell): string[] {
  const features = engineFeatures(cell)
  return [
    "cargo",
    "build",
    "--locked",
    "--manifest-path",
    cell.engineManifestPath,
    ...(cell.engine.package === undefined ? [] : ["-p", cell.engine.package]),
    "--bin",
    cell.engine.bin,
    ...(features.length === 0 ? [] : ["--features", features.join(",")]),
  ]
}

export function buildEngine(cell: EngineCell, repoRoot: string, stateDir: string): string {
  buildEngineHelpers({ repoRoot, stateDir, targetDir: targetDir(cell, stateDir) })
  return verifiedBuild({
    label: cell.engine.bin,
    targetBinary: engineBinary(cell, stateDir),
    staleOutputs: () => cargoBinaryOutputs(targetDir(cell, stateDir), cell.engine.bin),
    copyTo: verifiedEngineBinary(cell, stateDir),
    build: () => cargoBuildEngine(cell, repoRoot, stateDir),
    missingFeatures: engineFeatureProbe(cell, stateDir),
  })
}

function cargoBuildEngine(cell: EngineCell, repoRoot: string, stateDir: string): void {
  const args = engineBuildArgs(cell)
  const result = run(args, repoRoot, childEnv({ CARGO_TARGET_DIR: targetDir(cell, stateDir) }))
  if (result.ok) return
  if (LOCKED_BINARY.test(result.output)) {
    throw new Error(
      `${engineBinary(cell, stateDir)} is in use by another process (a TUI, Desktop or VS Code sidecar?), so cargo cannot relink it. ` +
        "Stop that process, or set CONFORMANCE_CARGO_TARGET_DIR to build the conformance engine separately.",
    )
  }
  throw new Error(`cargo build of ${cell.engine.bin} failed:\n${result.output.slice(-4000)}`)
}

export const STAGED_ENGINE_PREFIX = "engine-"

function stageEngine(cell: EngineCell, binDir: string, stateDir: string): string {
  const stamp = `${cell.engine.bin}-${cell.id}-${Date.now()}`
  const dir = join(binDir, `${STAGED_ENGINE_PREFIX}${stamp}`)
  mkdirSync(dir, { recursive: true })
  const staged = join(dir, executable(stamp))
  const built = verifiedEngineBinary(cell, stateDir)
  if (!existsSync(built)) throw new Error(`the ${cell.id} engine has not been built and verified in this run`)
  copyFileSync(built, staged)
  stageHelpers(stateDir, dir)
  for (const name of readdirSync(binDir)) {
    const path = join(binDir, name)
    if (path === dir || !(name.startsWith(STAGED_ENGINE_PREFIX) || name.startsWith(cell.engine.bin))) continue
    removeStagedCopy(path)
  }
  return staged
}

export function removeStagedCopy(path: string): void {
  try {
    if (!statSync(path).isDirectory()) {
      rmSync(path, { force: true })
      return
    }
    for (const name of readdirSync(path)) rmSync(join(path, name), { force: true })
    rmdirSync(path)
  } catch {
    return
  }
}

export type EngineProfile = {
  readonly root: string
  readonly workspace: string
  readonly password: string
  readonly clockFile: string
  readonly env: Readonly<Record<string, string>>
}

const CLOCK_OFFSET_ENV = "ELLMGATE_TEST_CLOCK_OFFSET_FILE"
const CLOCK_FILE = "test-clock-offset-ms"

const ACCOUNT_NAME_VARIABLES = ["USERNAME", "USER", "LOGNAME"] as const

export function principalAccountEnv(identityName: string): Readonly<Record<string, string>> {
  const account = `conformance-${createHash("sha256").update(identityName).digest("hex").slice(0, 16)}`
  return Object.fromEntries(ACCOUNT_NAME_VARIABLES.map((name) => [name, account]))
}

export function engineProfileRoot(stateDir: string, cellId: string): string {
  return join(stateDir, "engine", cellId)
}

export function engineStateFolder(root: string, platform: NodeJS.Platform = process.platform): string {
  return join(root, "home", ...ManagedPaths.relativeUserRoot(platform), "state")
}

export function engineClockFile(
  stateDir: string,
  cellId: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return join(engineStateFolder(join(stateDir, "engine", cellId), platform), CLOCK_FILE)
}

export function writeClockOffset(file: string, offsetMs: number): void {
  if (!Number.isSafeInteger(offsetMs) || offsetMs < 0)
    throw new Error("a clock offset is a whole number of milliseconds")
  mkdirSync(dirname(file), { recursive: true })
  const staged = `${file}.next`
  writeFileSync(staged, String(offsetMs))
  renameSync(staged, file)
}

export function engineProfile(input: {
  readonly stateDir: string
  readonly cellId: string
  readonly consoleUrl: string
  readonly gatewayUrl: string
  readonly trustAnchor: string
  readonly clockOffsetMs: number
  readonly requireTestClock?: boolean
}): EngineProfile {
  const root = engineProfileRoot(input.stateDir, input.cellId)
  const rel = relative(input.stateDir, root)
  if (!isAbsolute(input.stateDir) || rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).length !== 2)
    throw new Error("the engine profile escaped the state folder")
  mkdirSync(root, { recursive: true })
  for (const name of readdirSync(root)) if (name !== "logs") rmSync(join(root, name), { recursive: true, force: true })
  const at = (name: string) => join(root, name)
  const dirs: Record<string, string> =
    process.platform === "win32"
      ? { USERPROFILE: at("home"), HOME: at("home"), LOCALAPPDATA: at("localappdata"), APPDATA: at("appdata") }
      : {
          HOME: at("home"),
          XDG_DATA_HOME: at("data"),
          XDG_CONFIG_HOME: at("config"),
          XDG_CACHE_HOME: at("cache"),
          XDG_STATE_HOME: at("state"),
        }
  const extra = {
    ELLMGATE_TEST_HOME: at("home"),
    ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR: at("keys"),
    ELLMGATE_MANAGED_CONFIG_DIR: at("managed"),
    ELLMGATE_LOG_DIR: at("logs"),
  }
  for (const dir of [...Object.values(dirs), ...Object.values(extra), at("workspace")])
    mkdirSync(dir, { recursive: true })
  const password = randomBytes(24).toString("base64url")
  const clockFile = engineClockFile(input.stateDir, input.cellId)
  writeClockOffset(clockFile, input.clockOffsetMs)
  return {
    root,
    workspace: at("workspace"),
    password,
    clockFile,
    env: {
      ...dirs,
      ...extra,
      ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE: "1",
      ELLMGATE_TEST_ASSUME_ADMINISTRATOR: "1",
      ...(input.requireTestClock === true ? { ELLMGATE_REQUIRE_TEST_CLOCK: "1" } : {}),
      ELLMGATE_SERVER_PASSWORD: password,
      ELLMGATE_ADMIN_CONSOLE_URL: input.consoleUrl,
      ELLMGATE_GATEWAY_URL: input.gatewayUrl,
      ...(/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/.test(input.gatewayUrl)
        ? { ELLMGATE_ALLOW_LOCAL_HTTP: "true" }
        : {}),
      ELLMGATE_CONFIG_TRUST_ANCHOR: input.trustAnchor,
      [CLOCK_OFFSET_ENV]: clockFile,
      NODE_ENV: "test",
      ELLMGATE_ENV: "development",
    },
  }
}

export async function startEngine(input: {
  readonly cell: EngineCell
  readonly profile: EngineProfile
  readonly port: number
  readonly binDir: string
  readonly stateDir: string
  readonly logDir: string
  readonly onStarted: (tracked: Tracked) => void
}): Promise<Tracked> {
  const binary = stageEngine(input.cell, input.binDir, input.stateDir)
  const tracked = startDetached({
    name: `engine-${input.cell.id}`,
    argv: [binary, "serve", "--hostname", "127.0.0.1", "--port", String(input.port)],
    cwd: input.profile.root,
    env: childEnv(input.profile.env),
    logDir: input.logDir,
    marker: basename(binary),
  })
  input.onStarted(tracked)
  const healthy = await waitForHttp(
    `http://127.0.0.1:${input.port}${ENGINE_HEALTH_PATH}`,
    120_000,
    (status) => status < 500,
    tracked,
  )
  if (!healthy)
    throw new Error(
      `the ${input.cell.id} engine did not start; see ${join(input.logDir, `engine-${input.cell.id}.log`)}`,
    )
  return tracked
}
