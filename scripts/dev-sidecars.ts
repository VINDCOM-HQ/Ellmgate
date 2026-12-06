import { $ } from "bun"
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

export type Profile = "debug" | "release"

export type SidecarBuild = {
  readonly target: string
  readonly profile: Profile
}

const ROOT = resolve(import.meta.dir, "..")
export const ENGINE_DIR = join(ROOT, "packages", "ellmgate-engine")
export const NETPROXY_DIR = join(ROOT, "packages", "sandbox-netproxy")
export const TUI_DIR = join(ROOT, "packages", "ellmgate-tui")
export const KEYCHAIN_HELPER_DIR = join(ROOT, "packages", "keychain-helper")
export const ENGINE_SIGNING_ID = "au.com.ellmgate.engine"

const HOST_TARGETS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  darwin: { arm64: "aarch64-apple-darwin", x64: "x86_64-apple-darwin" },
  linux: { arm64: "aarch64-unknown-linux-gnu", x64: "x86_64-unknown-linux-gnu" },
  win32: { x64: "x86_64-pc-windows-msvc" },
}

const CARGO_INJECTED_PREFIXES = ["CARGO_PKG_", "CARGO_CFG_", "CARGO_FEATURE_", "CARGO_MANIFEST_", "DEP_"] as const

const CARGO_INJECTED_NAMES: ReadonlySet<string> = new Set([
  "CARGO",
  "CARGO_BIN_NAME",
  "CARGO_CRATE_NAME",
  "CARGO_ENCODED_RUSTFLAGS",
  "CARGO_MAKEFLAGS",
  "CARGO_PRIMARY_PACKAGE",
  "CARGO_TARGET_DIR",
  "CARGO_TARGET_TMPDIR",
  "CLIPPY_ARGS",
  "CLIPPY_TERMINAL_WIDTH",
  "OUT_DIR",
  "RUSTC",
  "RUSTC_LINKER",
  "RUSTC_WORKSPACE_WRAPPER",
  "RUSTDOC",
  "RUSTUP_TOOLCHAIN",
])

export function injectedByCargo(name: string): boolean {
  return CARGO_INJECTED_NAMES.has(name) || CARGO_INJECTED_PREFIXES.some((prefix) => name.startsWith(prefix))
}

export function hostTarget(platform: string = process.platform, arch: string = process.arch): string {
  const target = HOST_TARGETS[platform]?.[arch]
  if (target) return target
  throw new Error(`Ellmgate has no development sidecars for ${platform} on ${arch}`)
}

export function developmentBuild(target: string = hostTarget()): SidecarBuild {
  return { target, profile: "debug" }
}

export function executable(file: string, target: string): string {
  return target.endsWith("windows-msvc") && !file.endsWith(".exe") ? `${file}.exe` : file
}

export function cargoFlags(build: SidecarBuild, host: string = hostTarget()): string[] {
  const release = build.profile === "release" ? ["--release"] : []
  const target = build.target === host ? [] : ["--target", build.target]
  return [...release, ...target]
}

export function outputDir(targetDir: string, build: SidecarBuild, host: string = hostTarget()): string {
  return build.target === host ? join(targetDir, build.profile) : join(targetDir, build.target, build.profile)
}

export function buildEnvironment(
  inherited: Readonly<Record<string, string | undefined>>,
  targetDir: string,
): Record<string, string> {
  const kept = Object.entries(inherited).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !injectedByCargo(entry[0]),
  )
  return { ...Object.fromEntries(kept), CARGO_TARGET_DIR: targetDir }
}

export function engineTargetDir(): string {
  return join(ENGINE_DIR, "target")
}

export function netproxyTargetDir(): string {
  return join(NETPROXY_DIR, "target")
}

export function tuiTargetDir(inherited: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = inherited.CARGO_TARGET_DIR?.trim()
  return configured ? resolve(TUI_DIR, configured) : join(TUI_DIR, "target")
}

async function editionBinary(script: string): Promise<string> {
  return (await $`sh ${script} binary`.cwd(dirname(dirname(script))).text()).trim()
}

function announce(message: string): void {
  process.stdout.write(`${message}\n`)
}

export async function buildEngine(build: SidecarBuild = developmentBuild()): Promise<string> {
  const script = join(ENGINE_DIR, "scripts", "engine-edition.sh")
  const targetDir = engineTargetDir()
  const binary = await editionBinary(script)
  announce(`Building the Ellmgate engine (${binary}, ${build.profile}); the first build can take several minutes...`)
  await $`sh ${script} build ${cargoFlags(build)}`.cwd(ENGINE_DIR).env(buildEnvironment(process.env, targetDir))
  const built = executable(join(outputDir(targetDir, build), binary), build.target)
  if (!existsSync(built)) throw new Error(`The engine build finished but ${built} is missing`)
  return built
}

export async function buildNetproxy(build: SidecarBuild = developmentBuild()): Promise<string> {
  const targetDir = netproxyTargetDir()
  announce(`Building the Ellmgate network proxy (${build.profile})...`)
  await $`cargo build -p ellmgate-netproxy ${cargoFlags(build)}`
    .cwd(NETPROXY_DIR)
    .env(buildEnvironment(process.env, targetDir))
  const built = executable(join(outputDir(targetDir, build), "ellmgate-netproxy"), build.target)
  if (!existsSync(built)) throw new Error(`The network proxy build finished but ${built} is missing`)
  return built
}

export async function buildTui(build: SidecarBuild = developmentBuild()): Promise<string> {
  const script = join(TUI_DIR, "scripts", "tui-edition.sh")
  const targetDir = tuiTargetDir()
  const binary = await editionBinary(script)
  announce(`Building the Ellmgate terminal client (${binary}, ${build.profile})...`)
  await $`sh ${script} build ${cargoFlags(build)}`.cwd(TUI_DIR).env(buildEnvironment(process.env, targetDir))
  const built = executable(join(outputDir(targetDir, build), binary), build.target)
  if (!existsSync(built)) throw new Error(`The terminal client build finished but ${built} is missing`)
  return built
}

export function isCurrent(source: string, destination: string): boolean {
  if (!existsSync(destination)) return false
  return statSync(destination).mtimeMs >= statSync(source).mtimeMs
}

export function place(source: string, destination: string): string {
  if (isCurrent(source, destination)) return destination
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  if (process.platform !== "win32") chmodSync(destination, 0o755)
  announce(`Placed ${source} -> ${destination}`)
  return destination
}

export async function signOnMac(binary: string, identifier: string): Promise<void> {
  if (process.platform !== "darwin") return
  await $`sh ${join(TUI_DIR, "scripts", "sign-dev-binary.sh")} ${binary} ${identifier}`
}

export async function ensureKeychainHelper(): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined
  const helper = join(KEYCHAIN_HELPER_DIR, "dist", "ellmgate-keychain-helper")
  if (!existsSync(helper)) await $`bash build.sh`.cwd(KEYCHAIN_HELPER_DIR)
  return helper
}

export type DevSidecars = {
  readonly engine: string
  readonly netproxy: string
}

export async function buildDevSidecars(build: SidecarBuild = developmentBuild()): Promise<DevSidecars> {
  const engine = await buildEngine(build)
  const netproxy = await buildNetproxy(build)
  return { engine, netproxy }
}
