import { $ } from "bun"
import { copyFile, mkdir } from "node:fs/promises"
import { dirname } from "node:path"
import {
  buildEngine as buildSharedEngine,
  buildNetproxy as buildSharedNetproxy,
  buildTui as buildSharedTui,
  developmentBuild,
  ENGINE_SIGNING_ID as SHARED_ENGINE_SIGNING_ID,
  ensureKeychainHelper as ensureSharedKeychainHelper,
  signOnMac as signSharedOnMac,
} from "../../../../scripts/dev-sidecars"
import { executable, isAppleTarget, sidecarPath } from "./targets"

const SANDBOX_WIN_PACKAGE = "../sandbox-win"
export const ENGINE_SIGNING_ID = SHARED_ENGINE_SIGNING_ID

async function place(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  await copyFile(source, destination)
  process.stdout.write(`Copied ${source} to ${destination}\n`)
}

export async function buildEngine(target: string): Promise<string> {
  const built = await buildSharedEngine(developmentBuild(target))
  const destination = sidecarPath("ellmgate-engine", target)
  await place(built, destination)
  return destination
}

export async function buildTui(target: string): Promise<string | undefined> {
  if (isAppleTarget(target)) return undefined
  const built = await buildSharedTui(developmentBuild(target))
  const destination = sidecarPath("ellmgate-tui", target)
  await place(built, destination)
  return destination
}

export async function buildNetproxy(target: string): Promise<string> {
  const built = await buildSharedNetproxy(developmentBuild(target))
  const destination = sidecarPath("ellmgate-netproxy", target)
  await place(built, destination)
  return destination
}

export function isWindowsTarget(target: string): boolean {
  return target.endsWith("windows-msvc")
}

export async function buildSandbox(target: string): Promise<string | undefined> {
  if (!isWindowsTarget(target)) return undefined
  await $`cargo build --locked --release --target ${target} -p ellmgate-sandbox-win`.cwd(SANDBOX_WIN_PACKAGE)
  const destination = sidecarPath("ellmgate-sandbox", target)
  await place(executable(`${SANDBOX_WIN_PACKAGE}/target/${target}/release/ellmgate-sandbox`), destination)
  return destination
}

export async function signOnMac(binary: string, identifier: string): Promise<void> {
  if (process.platform !== "darwin") return
  await signSharedOnMac(binary, identifier)
  process.stdout.write(`Signed ${binary} as ${identifier}\n`)
}

export async function ensureKeychainHelper(): Promise<string> {
  const helper = await ensureSharedKeychainHelper()
  if (!helper) throw new Error("The keychain helper is built only on macOS")
  return helper
}

export async function copyBesideDebugApp(directory: string, binaries: Readonly<Record<string, string>>): Promise<void> {
  for (const [name, source] of Object.entries(binaries)) await place(source, `${directory}/${name}`)
}
