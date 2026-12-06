import { createHash } from "node:crypto"
import { resolve } from "node:path"
import { z } from "zod"

export const PORT_ROLES = [
  "console",
  "gateway",
  "upstream",
  "relay",
  "activation",
  "metrics",
  "engine",
  "mcp",
  "web",
  "postgres",
  "redis",
  "extension",
  "bot",
  "idp",
  "machine",
] as const
export type PortRole = (typeof PORT_ROLES)[number]
export type Ports = Readonly<Record<PortRole, number>>

export const LEGACY_PORTS: Ports = {
  console: 5310,
  gateway: 5311,
  upstream: 5312,
  relay: 5313,
  activation: 5314,
  metrics: 5315,
  engine: 5316,
  mcp: 5317,
  web: 5318,
  postgres: 55440,
  redis: 56390,
  extension: 5319,
  bot: 5320,
  idp: 5321,
  machine: 5322,
}

export const LEGACY_CONTAINERS = { postgres: "ellmgate-controls-pg", redis: "ellmgate-controls-redis" } as const
export type Containers = { readonly postgres: string; readonly redis: string }

export const BLOCK_SIZE = 16
export const BLOCK_FIRST_PORT = 20_000
export const BLOCK_COUNT = 500
export const MAX_BLOCK_ATTEMPTS = 24

const PortBase = z.coerce
  .number()
  .int()
  .min(1024)
  .max(65_535 - BLOCK_SIZE)

export function blockPorts(base: number): Ports {
  const at = (role: PortRole) => base + PORT_ROLES.indexOf(role)
  return {
    console: at("console"),
    gateway: at("gateway"),
    upstream: at("upstream"),
    relay: at("relay"),
    activation: at("activation"),
    metrics: at("metrics"),
    engine: at("engine"),
    mcp: at("mcp"),
    web: at("web"),
    postgres: at("postgres"),
    redis: at("redis"),
    extension: at("extension"),
    bot: at("bot"),
    idp: at("idp"),
    machine: at("machine"),
  }
}

export function portForOlderState(ports: { readonly console: number }, role: PortRole): number {
  if (ports.console === LEGACY_PORTS.console) return LEGACY_PORTS[role]
  return ports.console + PORT_ROLES.indexOf(role)
}

export function stackKey(stateDir: string): string {
  return createHash("sha256").update(resolve(stateDir).toLowerCase()).digest("hex").slice(0, 12)
}

export function derivedBase(stateDir: string, attempt: number): number {
  const seed = Number.parseInt(stackKey(stateDir).slice(0, 8), 16)
  const block = (seed + attempt) % BLOCK_COUNT
  return BLOCK_FIRST_PORT + block * BLOCK_SIZE
}

export function explicitPortBase(env: Readonly<Record<string, string | undefined>>): number | null {
  const raw = env.CONFORMANCE_PORT_BASE?.trim()
  if (raw === undefined || raw.length === 0) return null
  const parsed = PortBase.safeParse(raw)
  if (!parsed.success)
    throw new Error(`CONFORMANCE_PORT_BASE must be a whole number from 1024 to ${65_535 - BLOCK_SIZE}, not ${raw}`)
  return parsed.data
}

export function usesLegacyLayout(env: Readonly<Record<string, string | undefined>>): boolean {
  const dir = env.CONFORMANCE_STATE_DIR?.trim()
  return (dir === undefined || dir.length === 0) && explicitPortBase(env) === null
}

export function containersFor(stateDir: string, legacy: boolean): Containers {
  if (legacy) return LEGACY_CONTAINERS
  const key = stackKey(stateDir)
  return { postgres: `ellmgate-controls-${key}-pg`, redis: `ellmgate-controls-${key}-redis` }
}

export type PortProbe = (port: number) => Promise<boolean>

export async function choosePorts(input: {
  readonly stateDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly free: PortProbe
}): Promise<Ports> {
  const explicit = explicitPortBase(input.env)
  if (explicit !== null) return blockPorts(explicit)
  if (usesLegacyLayout(input.env)) return LEGACY_PORTS
  for (let attempt = 0; attempt < MAX_BLOCK_ATTEMPTS; attempt += 1) {
    const ports = blockPorts(derivedBase(input.stateDir, attempt))
    const checks = await Promise.all(Object.values(ports).map((port) => input.free(port)))
    if (checks.every(Boolean)) return ports
  }
  throw new Error(
    `no free block of ${BLOCK_SIZE} ports was found for ${input.stateDir}; set CONFORMANCE_PORT_BASE to a free range`,
  )
}

async function answers(port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: { data: () => undefined, error: () => undefined },
    })
    socket.end()
    return true
  } catch {
    return false
  }
}

function bindable(port: number): boolean {
  try {
    const listener = Bun.listen({ hostname: "127.0.0.1", port, socket: { data: () => undefined } })
    listener.stop(true)
    return true
  } catch {
    return false
  }
}

export async function portFree(port: number): Promise<boolean> {
  if (await answers(port)) return false
  return bindable(port)
}

export function busyPortMessage(role: string, port: number): string {
  return (
    `port ${port} for the ${role} is already in use by a process this stack did not start. ` +
    "Stop that process, or give this stack its own ports with CONFORMANCE_STATE_DIR or CONFORMANCE_PORT_BASE"
  )
}
