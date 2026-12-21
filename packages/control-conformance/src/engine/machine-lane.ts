import { createHash, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { z } from "zod"
import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { containerBuildJobsArgs } from "../stack/build-jobs"
import { spawnHiddenSync } from "../stack/hidden-spawn"

export const BUILD_IMAGE =
  "rust:1.93-slim-bookworm@sha256:5b9332190bb3b9ece73b810cd1f1e9f06343b294ce184bcb067f0747d7d333ea"
export const LANE_DIR = resolve(import.meta.dir, "..", "..", "machine-lane")
export const DOCKERFILE = join(LANE_DIR, "Dockerfile")
export const ENTRY = join(LANE_DIR, "entry.sh")
export const ENGINE_BINARY = "ellmgate-engine"
export const ENGINE_FEATURES = "insecure-test-storage,test-clock"
export const CARGO_DIR_ENV = "CONFORMANCE_MACHINE_CARGO_DIR"
export const LANE_SWITCH_ENV = "CONFORMANCE_MACHINE_LANE"
export const CONTAINER_BIN_DIR = "/lane/bin"
export const CONTAINER_RUN_DIR = "/lane/run"
export const CONTAINER_ENTRY = "/lane/entry.sh"

export const WINDOWS_PRE_COMMIT_REASON =
  "Windows pre-commit records the machine-scope engine lane as skipped: it runs a Linux engine at machine scope in a container, so it runs in develop CI on Linux and locally through Docker (bun run controls run)"

export const SWITCHED_OFF_REASON =
  "CONFORMANCE_MACHINE_LANE is off for this run, so the machine-scope engine lane runs in its own job"

export type Run = { readonly ok: boolean; readonly code: number; readonly output: string }

export type Docker = { readonly run: (argv: readonly string[], input?: string) => Run }

export function systemDocker(): Docker {
  return {
    run: (argv, input) => {
      const result = spawnHiddenSync(["docker", ...argv], input === undefined ? {} : { input })
      const code = result.code ?? -1
      return { ok: code === 0, code, output: `${result.stdout}${result.stderr}` }
    },
  }
}

export type Availability = { readonly available: true } | { readonly available: false; readonly reason: string }

export function machineLaneAvailability(
  docker: Docker,
  context: { readonly platform: NodeJS.Platform; readonly preCommit: boolean },
  env: Readonly<Record<string, string | undefined>> = {},
): Availability {
  if (env[LANE_SWITCH_ENV] === "off") return { available: false, reason: SWITCHED_OFF_REASON }
  if (context.preCommit && context.platform === "win32") return { available: false, reason: WINDOWS_PRE_COMMIT_REASON }
  const server = (() => {
    try {
      return docker.run(["version", "--format", "{{.Server.Os}}"])
    } catch {
      return { ok: false, code: -1, output: "" }
    }
  })()
  if (!server.ok)
    return {
      available: false,
      reason: "Docker is not available, so the machine-scope engine lane cannot run its Linux engine container",
    }
  if (server.output.trim() !== "linux")
    return {
      available: false,
      reason: `Docker runs ${server.output.trim()} containers, and the machine-scope engine lane needs a Linux container`,
    }
  return { available: true }
}

export function imageTag(stackKey: string): string {
  const digest = createHash("sha256").update(readFileSync(DOCKERFILE)).digest("hex").slice(0, 12)
  return `ellmgate-controls-machine-lane:${digest}-${stackKey}`
}

export function containerName(stackKey: string): string {
  return `ellmgate-controls-${stackKey}-machine-engine`
}

export function cargoDir(stateDir: string, env: Readonly<Record<string, string | undefined>>): string {
  const configured = env[CARGO_DIR_ENV]?.trim()
  return configured === undefined || configured.length === 0 ? join(stateDir, "machine-cargo") : configured
}

export function engineBinaryPath(cargo: string): string {
  return join(cargo, "target", "debug", ENGINE_BINARY)
}

export function buildArgv(input: {
  readonly repoRoot: string
  readonly cargo: string
  readonly env: Readonly<Record<string, string | undefined>>
}): string[] {
  return [
    "run",
    "--rm",
    "-v",
    `${input.repoRoot}:/src:ro`,
    "-v",
    `${join(input.cargo, "target")}:/target`,
    "-v",
    `${join(input.cargo, "registry")}:/usr/local/cargo/registry`,
    "-v",
    `${join(input.cargo, "git")}:/usr/local/cargo/git`,
    "-e",
    "CARGO_TARGET_DIR=/target",
    "-e",
    "CARGO_INCREMENTAL=0",
    ...containerBuildJobsArgs(input.env),
    BUILD_IMAGE,
    "cargo",
    "build",
    "--locked",
    "--manifest-path",
    "/src/packages/ellmgate-engine/Cargo.toml",
    "--bin",
    ENGINE_BINARY,
    "--no-default-features",
    "--features",
    ENGINE_FEATURES,
  ]
}

export type Network = { readonly mode: "host" } | { readonly mode: "forward"; readonly publish: number }

export function networkFor(platform: NodeJS.Platform, enginePort: number): Network {
  return platform === "linux" ? { mode: "host" } : { mode: "forward", publish: enginePort }
}

const PINNED_KEY = /^(k1_[A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{43})$/

export const MachinePolicy = z.strictObject({
  consoleUrl: z.string().url(),
  expectedDeploymentId: z.string().uuid(),
  pinnedKeys: z.array(z.strictObject({ kid: z.string(), publicKey: z.string() })).min(1),
  allowUserEnrollment: z.literal(false),
  trustedCaCertificates: TrustedCa.PemList.optional(),
})
export type MachinePolicy = z.infer<typeof MachinePolicy>

export function machinePolicy(input: {
  readonly consoleUrl: string
  readonly deploymentId: string
  readonly pinnedKey: string
  readonly trustedCaCertificates?: readonly string[]
}): MachinePolicy {
  const pinned = PINNED_KEY.exec(input.pinnedKey)
  if (pinned === null) throw new Error("the console's pinned key is not a kid:publicKey pair")
  return MachinePolicy.parse({
    consoleUrl: input.consoleUrl,
    expectedDeploymentId: input.deploymentId,
    pinnedKeys: [{ kid: pinned[1], publicKey: pinned[2] }],
    allowUserEnrollment: false,
    ...(input.trustedCaCertificates === undefined ? {} : { trustedCaCertificates: input.trustedCaCertificates }),
  })
}

export type MachineConsoleTls = { readonly origin: string; readonly caFile: string }

export function machineConsoleEndpoint(consoleUrl: string, tls?: MachineConsoleTls) {
  const url = new URL(tls?.origin ?? consoleUrl)
  if (tls === undefined) return { consoleUrl, consolePort: Number(url.port || 80) }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("The machine fixture TLS Console must be an HTTPS origin on the local loopback.")
  }
  return {
    consoleUrl: url.origin,
    consolePort: Number(url.port || 443),
    trustedCaCertificates: TrustedCa.PemList.parse([readFileSync(tls.caFile, "utf8")]),
  }
}

export type ContainerInput = {
  readonly name: string
  readonly image: string
  readonly network: Network
  readonly cargo: string
  readonly runDir: string
  readonly env: Readonly<Record<string, string>>
}

function envArgs(env: Readonly<Record<string, string>>): string[] {
  return Object.entries(env)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([name, value]) => ["-e", `${name}=${value}`])
}

function networkArgs(network: Network): string[] {
  if (network.mode === "host") return ["--network", "host"]
  return ["--add-host", "host.docker.internal:host-gateway", "-p", `127.0.0.1:${network.publish}:${network.publish}`]
}

export function containerArgv(input: ContainerInput): string[] {
  return [
    "run",
    "--rm",
    "-i",
    "--name",
    input.name,
    ...networkArgs(input.network),
    "-v",
    `${join(input.cargo, "target", "debug")}:${CONTAINER_BIN_DIR}:ro`,
    "-v",
    `${input.runDir}:${CONTAINER_RUN_DIR}:ro`,
    "-v",
    `${ENTRY}:${CONTAINER_ENTRY}:ro`,
    ...envArgs({
      ...input.env,
      LANE_BRIDGE: input.network.mode,
      LANE_BIN: CONTAINER_BIN_DIR,
      LANE_RUN: CONTAINER_RUN_DIR,
    }),
    input.image,
    "sh",
    CONTAINER_ENTRY,
  ]
}

export function secretLines(token: string, password: string): string {
  return `${token}\n${password}\n`
}

export function newEnginePassword(): string {
  return randomBytes(24).toString("base64url")
}

export function laneMarker(
  log: string,
  marker: "lane-enrolled" | "lane-serving" | "lane-enrol-refused",
): string | null {
  const line = log.split("\n").find((entry) => entry.startsWith(marker))
  return line === undefined ? null : line.slice(marker.length).trim()
}

export function writeRunDir(runDir: string, policy: MachinePolicy): void {
  mkdirSync(runDir, { recursive: true })
  writeFileSync(join(runDir, "enrollment.json"), `${JSON.stringify(policy)}\n`)
}

export function readLog(logFile: string): string {
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "")
  return `${read(logFile)}${read(`${logFile}.err`)}`
}

export function clearLog(logFile: string): void {
  rmSync(logFile, { force: true })
  rmSync(`${logFile}.err`, { force: true })
}
