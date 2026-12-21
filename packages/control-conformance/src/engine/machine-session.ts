import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import type { ConsoleClient } from "../stack/console-client"
import { consoleUrl } from "../stack/launch"
import { spawnHiddenToLog } from "../stack/hidden-spawn"
import { stackKey } from "../stack/ports"
import type { StackState } from "../stack/state"
import type { EngineCaller } from "./client"
import { ENGINE_HEALTH_PATH } from "./launch"
import {
  buildArgv,
  cargoDir,
  clearLog,
  containerArgv,
  containerName,
  DOCKERFILE,
  type Docker,
  engineBinaryPath,
  imageTag,
  LANE_DIR,
  laneMarker,
  machineConsoleEndpoint,
  machinePolicy,
  type MachineConsoleTls,
  networkFor,
  newEnginePassword,
  readLog,
  secretLines,
  systemDocker,
  writeRunDir,
} from "./machine-lane"

const READY_TIMEOUT_MS = 180_000
const READY_POLL_MS = 1000
export const MACHINE_TOKEN_LABEL = "Conformance machine-scope engine lane"

const CreatedToken = z.object({ data: z.object({ token: z.string().min(1) }).passthrough() })
const Deployment = z.object({
  data: z.object({ deploymentId: z.string().uuid(), pinnedKey: z.string().min(1) }).passthrough(),
})

export type MachineStack = {
  readonly repoRoot: string
  readonly dir: string
  readonly logDir: string
  readonly state: StackState
  readonly consoleTls?: MachineConsoleTls
}

export type Spawned = { readonly exited: Promise<number>; readonly kill: () => void }

export type MachineDeps = {
  readonly docker: Docker
  readonly spawn: (argv: readonly string[], stdin: string, logFile: string) => Spawned
  readonly healthy: (url: string) => Promise<boolean>
  readonly env: Readonly<Record<string, string | undefined>>
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
}

export function systemSpawn(): MachineDeps["spawn"] {
  return (argv, stdin, logFile) => {
    return spawnHiddenToLog(["docker", ...argv], { stdin, logFile, errFile: `${logFile}.err` })
  }
}

export async function engineHealthy(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url}${ENGINE_HEALTH_PATH}`, { signal: AbortSignal.timeout(2000) })
    return response.status < 500
  } catch {
    return false
  }
}

const built = new Set<string>()

export function prepareMachineLane(
  stack: Pick<MachineStack, "repoRoot" | "dir" | "logDir">,
  deps: Pick<MachineDeps, "docker" | "env">,
): string {
  const cargo = cargoDir(stack.dir, deps.env)
  const image = imageTag(stackKey(stack.dir))
  if (built.has(image)) return cargo
  for (const dir of ["target", "registry", "git"]) mkdirSync(join(cargo, dir), { recursive: true })
  mkdirSync(stack.logDir, { recursive: true })
  if (!deps.docker.run(["image", "inspect", image]).ok) {
    const result = deps.docker.run(["build", "-t", image, "-f", DOCKERFILE, LANE_DIR])
    if (!result.ok) throw new Error(`building the machine lane image failed:\n${result.output.slice(-2000)}`)
  }
  const compiled = deps.docker.run(buildArgv({ repoRoot: stack.repoRoot, cargo, env: deps.env }))
  writeFileSync(join(stack.logDir, "machine-lane-build.log"), compiled.output)
  if (!compiled.ok) throw new Error(`building the Linux engine failed:\n${compiled.output.slice(-3000)}`)
  if (!existsSync(engineBinaryPath(cargo))) throw new Error(`the Linux engine build left no ${engineBinaryPath(cargo)}`)
  built.add(image)
  return cargo
}

async function machineToken(client: ConsoleClient): Promise<string> {
  const created = await client.call("POST", "/api/v1/enrollments", {
    tokenClass: "bulk",
    label: `${MACHINE_TOKEN_LABEL} ${new Date().toISOString()}`,
    maxActivations: 1,
    expiresInHours: 1,
    hourlyCap: 1,
  })
  const parsed = CreatedToken.safeParse(created.body)
  if (created.status >= 300 || !parsed.success)
    throw new Error(`creating the machine enrolment token answered ${created.status}`)
  return parsed.data.data.token
}

async function deployment(client: ConsoleClient): Promise<z.infer<typeof Deployment>["data"]> {
  const read = await client.call("GET", "/api/v1/enrollment-deployment")
  const parsed = Deployment.safeParse(read.body)
  if (read.status >= 300 || !parsed.success)
    throw new Error(`reading the console deployment identity answered ${read.status}`)
  return parsed.data.data
}

export type MachineEngine = {
  readonly caller: EngineCaller
  readonly secrets: readonly string[]
  readonly stop: () => Promise<void>
}

async function exitedYet(spawned: Spawned): Promise<number | null> {
  return Promise.race([spawned.exited, Promise.resolve(null)])
}

export async function waitServing(
  input: { readonly spawned: Spawned; readonly logFile: string; readonly url: string },
  deps: Pick<MachineDeps, "healthy" | "sleep" | "now">,
): Promise<void> {
  const deadline = deps.now() + READY_TIMEOUT_MS
  while (deps.now() < deadline) {
    const code = await exitedYet(input.spawned)
    const log = readLog(input.logFile)
    const refused = laneMarker(log, "lane-enrol-refused")
    if (refused !== null) throw new Error(`the machine enrolment was refused (exit ${refused})`)
    if (code !== null) throw new Error(`the machine engine container exited with ${code} before it served`)
    if (laneMarker(log, "lane-serving") !== null && (await deps.healthy(input.url))) return
    await deps.sleep(READY_POLL_MS)
  }
  throw new Error(`the machine-scope engine did not serve within ${READY_TIMEOUT_MS / 1000} seconds`)
}

export async function startMachineEngine(
  stack: MachineStack,
  client: ConsoleClient,
  deps: MachineDeps,
): Promise<MachineEngine> {
  const { consolePort, ...console } = machineConsoleEndpoint(consoleUrl(stack.state), stack.consoleTls)
  const cargo = prepareMachineLane(stack, deps)
  const key = stackKey(stack.dir)
  const name = containerName(key)
  const port = stack.state.ports.machine
  const identity = await deployment(client)
  const token = await machineToken(client)
  const password = newEnginePassword()
  const runDir: ScratchDir = createScratchDirSync("machine-lane")
  writeRunDir(runDir.path, machinePolicy({ ...console, ...identity }))
  const logFile = join(stack.logDir, "machine-engine.log")
  clearLog(logFile)
  deps.docker.run(["rm", "-f", name])
  const spawned = deps.spawn(
    containerArgv({
      name,
      image: imageTag(key),
      network: networkFor(process.platform, port),
      cargo,
      runDir: runDir.path,
      env: {
        CONSOLE_PORT: String(consolePort),
        GATEWAY_PORT: String(stack.state.ports.gateway),
        ENGINE_PORT: String(port),
        CLOCK_OFFSET_MS: String(Math.max(0, Math.floor(stack.state.clockOffsetMs))),
      },
    }),
    secretLines(token, password),
    logFile,
  )
  const stop = async () => {
    deps.docker.run(["rm", "-f", name])
    spawned.kill()
    removeScratchDirSync(runDir)
  }
  const url = `http://127.0.0.1:${port}`
  try {
    await waitServing({ spawned, logFile, url }, deps)
  } catch (error) {
    await stop()
    throw error
  }
  return { caller: { url, password, workspace: runDir.path }, secrets: [token, password], stop }
}

export function systemMachineDeps(): MachineDeps {
  return {
    docker: systemDocker(),
    spawn: systemSpawn(),
    healthy: engineHealthy,
    env: process.env,
    sleep: (ms) => Bun.sleep(ms),
    now: () => Date.now(),
  }
}

export function removeMachineLaneContainer(stateDir: string, docker: Docker = systemDocker()): void {
  const available = docker.run(["version", "--format", "{{.Server.Os}}"])
  if (available.ok) docker.run(["rm", "-f", containerName(stackKey(stateDir))])
}
