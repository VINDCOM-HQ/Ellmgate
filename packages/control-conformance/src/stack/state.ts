import { createHash, createHmac, randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import { generateEntitlementKeyPair } from "../activation/entitlement"
import {
  choosePorts,
  type Containers,
  containersFor,
  LEGACY_CONTAINERS,
  LEGACY_PORTS,
  type PortProbe,
  type Ports as PortMap,
  portForOlderState,
  usesLegacyLayout,
} from "./ports"

export const DEFAULT_PORTS = LEGACY_PORTS
export const CONSOLE_DATABASE = "admin_console_controls_test"
export const CONSOLE_ROLE = "admin_console_controls"

export function gatewayDatabase(cell: string): string {
  return `gateway_controls_${cell.replaceAll("-", "_")}_test`
}

const CONTAINER_NAME = /^ellmgate-controls-[a-z0-9-]+$/

const HexSecret = z.string().regex(/^[0-9a-f]{64}$/)

const Ports = z
  .object({
    console: z.number().int(),
    gateway: z.number().int(),
    upstream: z.number().int(),
    relay: z.number().int(),
    activation: z.number().int(),
    metrics: z.number().int().default(DEFAULT_PORTS.metrics),
    engine: z.number().int().default(DEFAULT_PORTS.engine),
    mcp: z.number().int().default(DEFAULT_PORTS.mcp),
    web: z.number().int().default(DEFAULT_PORTS.web),
    postgres: z.number().int(),
    redis: z.number().int(),
    extension: z.number().int().optional(),
    bot: z.number().int().optional(),
    idp: z.number().int().optional(),
    machine: z.number().int().optional(),
  })
  .transform(({ extension, bot, idp, machine, ...ports }) => ({
    ...ports,
    extension: extension ?? portForOlderState(ports, "extension"),
    bot: bot ?? portForOlderState(ports, "bot"),
    idp: idp ?? portForOlderState(ports, "idp"),
    machine: machine ?? portForOlderState(ports, "machine"),
  }))

const ExtensionSecret = z.strictObject({ label: z.string().min(1).max(120), value: HexSecret })

const ExtensionState = z.strictObject({
  secrets: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/), ExtensionSecret).default({}),
  databases: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-z0-9_]{0,57}_test$/),
        role: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
      }),
    )
    .default([]),
  console: z.boolean().default(false),
  sidecarKey: z.string().nullable().default(null),
})
export type ExtensionState = z.infer<typeof ExtensionState>

export const NO_EXTENSION_STATE: ExtensionState = { secrets: {}, databases: [], console: false, sidecarKey: null }

export const HeldTokenState = z.strictObject({
  accessToken: z.string().min(1).max(16_384),
  refreshToken: z.string().min(1).max(16_384).nullable(),
  expiresAtMs: z.number().int(),
})
export type HeldTokenState = z.infer<typeof HeldTokenState>

export const OwnerCredentials = z.strictObject({
  consoleCookies: z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/), z.string().min(1).max(8192)).default({}),
  webui: HeldTokenState.nullable().default(null),
  engine: HeldTokenState.nullable().default(null),
})
export type OwnerCredentials = z.infer<typeof OwnerCredentials>

export const NO_OWNER_CREDENTIALS: OwnerCredentials = { consoleCookies: {}, webui: null, engine: null }

export const StackState = z.object({
  version: z.literal(1),
  ports: Ports,
  secrets: z.object({
    postgresPassword: z.string().regex(/^[0-9a-f]{64}$/),
    consolePassword: z.string().regex(/^[0-9a-f]{64}$/),
    encryptionKey: z.string().regex(/^[0-9a-f]{64}$/),
    gatewayEncryptionKey: z.string().regex(/^[0-9a-f]{64}$/),
    consoleToGateway: z.string().regex(/^[0-9a-f]{64}$/),
    gatewayToConsole: z.string().regex(/^[0-9a-f]{64}$/),
    setupToken: z.string().regex(/^[0-9a-f]{64}$/),
    ownerPassword: z.string(),
    controlToken: z.string().regex(/^[0-9a-f]{64}$/),
    entitlementPrivateKeyPem: z.string(),
    entitlementPublicKeyPem: z.string(),
    recoveryKey: z.string().optional(),
  }),
  external: z.strictObject({ postgresAdminUrl: z.string().nullable(), redisUrl: z.string().nullable() }),
  processes: z.record(z.string(), z.strictObject({ pid: z.number().int(), marker: z.string().min(1) })).default({}),
  gatewayCell: z.string().nullable().default(null),
  gatewayEnvKey: z.string().nullable().default(null),
  serveHash: z.string().nullable().default(null),
  containers: z
    .strictObject({ postgres: z.string().regex(CONTAINER_NAME), redis: z.string().regex(CONTAINER_NAME) })
    .default(LEGACY_CONTAINERS),
  consoleTrustsFakes: z.boolean().default(false),
  clockOffsetMs: z.number().int().min(0).default(0),
  consoleClock: z.boolean().default(false),
  consoleDeviceOutage: z.boolean().default(false),
  extension: ExtensionState.default(NO_EXTENSION_STATE),
  ownerCredentials: OwnerCredentials.default(NO_OWNER_CREDENTIALS),
})
export type StackState = z.infer<typeof StackState>

export function stateDir(repoRoot: string): string {
  const base =
    process.env.CONFORMANCE_STATE_DIR ??
    join(process.env.LOCALAPPDATA ?? join(homedir(), ".cache"), "ellmgate-control-conformance")
  const repoKey = createHash("sha256").update(resolve(repoRoot).toLowerCase()).digest("hex").slice(0, 12)
  return join(base, repoKey)
}

function secret(): string {
  return randomBytes(32).toString("hex")
}

export type Layout = { readonly ports: PortMap; readonly containers: Containers }

export const LEGACY_LAYOUT: Layout = { ports: LEGACY_PORTS, containers: LEGACY_CONTAINERS }

export function freshState(
  env: Readonly<Record<string, string | undefined>>,
  layout: Layout = LEGACY_LAYOUT,
): StackState {
  const keys = generateEntitlementKeyPair()
  return {
    version: 1,
    ports: { ...layout.ports },
    secrets: {
      postgresPassword: secret(),
      consolePassword: secret(),
      encryptionKey: secret(),
      gatewayEncryptionKey: secret(),
      consoleToGateway: secret(),
      gatewayToConsole: secret(),
      setupToken: secret(),
      ownerPassword: `${randomBytes(18).toString("base64url")}Aa1!`,
      controlToken: secret(),
      entitlementPrivateKeyPem: keys.privateKeyPem,
      entitlementPublicKeyPem: keys.publicKeyPem,
    },
    external: {
      postgresAdminUrl: env.CONFORMANCE_POSTGRES_ADMIN_URL ?? null,
      redisUrl: env.CONFORMANCE_REDIS_URL ?? null,
    },
    processes: {},
    gatewayCell: null,
    gatewayEnvKey: null,
    serveHash: null,
    containers: { ...layout.containers },
    consoleTrustsFakes: false,
    clockOffsetMs: 0,
    consoleClock: false,
    consoleDeviceOutage: false,
    extension: NO_EXTENSION_STATE,
    ownerCredentials: NO_OWNER_CREDENTIALS,
  }
}

export function loadState(dir: string): StackState | null {
  const file = join(dir, "state.json")
  if (!existsSync(file)) return null
  const parsed = StackState.safeParse(JSON.parse(readFileSync(file, "utf8")))
  if (!parsed.success)
    throw new Error(`the conformance stack state in ${dir} is unreadable; run the down command and start again`)
  return parsed.data
}

export function saveState(dir: string, state: StackState): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "state.json"), JSON.stringify(state, null, 2), { mode: 0o600 })
}

export function clearState(dir: string): void {
  rmSync(join(dir, "state.json"), { force: true })
}

export function derivedSecret(state: StackState, purpose: string): string {
  return createHmac("sha256", state.secrets.controlToken).update(purpose).digest("hex")
}

export function fakeMcpSecret(state: StackState): string {
  return derivedSecret(state, "fake-mcp")
}

export async function layoutFor(
  dir: string,
  env: Readonly<Record<string, string | undefined>>,
  free: PortProbe,
): Promise<Layout> {
  const legacy = usesLegacyLayout(env)
  return { ports: await choosePorts({ stateDir: dir, env, free }), containers: containersFor(dir, legacy) }
}
