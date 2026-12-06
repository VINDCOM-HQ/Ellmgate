import { createHmac } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadEditions } from "../../../../scripts/community/editions"
import { isUnderEnterpriseRoot } from "../../../../scripts/local-db/hooks"

export const BOT_LANE_HOOK_FILE = join("scripts", "conformance-bot-lane.ts")

export const NO_BOT_LANE_REASON =
  "this tree has no Enterprise bot lane, so the bot surface cannot run (the bot host is Enterprise Edition)"

export type BotLaneSecrets = { readonly adapterPassword: string; readonly kek: string }

export type BotLaneEnvironment = {
  readonly repoRoot: string
  readonly stateDir: string
  readonly logDir: string
  readonly consoleUrl: string
  readonly gatewayUrl: string
  readonly ports: { readonly console: number; readonly gateway: number; readonly bot: number }
  readonly stackKey: string
  readonly secrets: BotLaneSecrets
  readonly clockOffsetMs: () => number
  readonly preCommit: boolean
  readonly platform: NodeJS.Platform
}

export type BotOwner = {
  readonly call: (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ) => Promise<{ readonly status: number; readonly body: unknown }>
}

export type BotAvailability = { readonly available: true } | { readonly available: false; readonly reason: string }

export type BotStepInput = { readonly action: string; readonly with: Readonly<Record<string, unknown>> }

export type BotSecret = { readonly name: string; readonly value: string }

export type BotRun = { readonly cell: string; readonly licensed: boolean }

export type BotSession = {
  readonly captures: Readonly<Record<string, string>>
  readonly secrets: readonly BotSecret[]
  readonly act: (step: BotStepInput) => Promise<readonly string[]>
  readonly stop: () => Promise<readonly string[]>
}

export type BotLaneHook = {
  readonly availability: (environment: BotLaneEnvironment) => Promise<BotAvailability>
  readonly validate: (spec: { readonly bot: unknown; readonly steps: readonly BotStepInput[] }) => readonly string[]
  readonly start: (environment: BotLaneEnvironment, owner: BotOwner, bot: unknown, run: BotRun) => Promise<BotSession>
  readonly down: (environment: BotLaneEnvironment) => Promise<void>
}

const HOOK_FUNCTIONS = ["availability", "validate", "start", "down"] as const

export function isBotLaneHook(value: unknown): value is BotLaneHook {
  if (typeof value !== "object" || value === null) return false
  return HOOK_FUNCTIONS.every((name) => name in value && typeof Reflect.get(value, name) === "function")
}

export function botLaneHookPaths(repoRoot: string): string[] {
  if (!existsSync(join(repoRoot, "editions.json"))) return []
  const editions = loadEditions(repoRoot)
  return editions.enterprise
    .filter((entry) => isUnderEnterpriseRoot(entry.path, editions.enterpriseRoot))
    .map((entry) => join(repoRoot, entry.path, BOT_LANE_HOOK_FILE))
    .filter((path) => existsSync(path))
}

export async function loadBotLane(repoRoot: string): Promise<BotLaneHook | null> {
  const paths = botLaneHookPaths(repoRoot)
  const [only, ...rest] = paths
  if (only === undefined) return null
  if (rest.length > 0) throw new Error(`more than one bot lane hook was found: ${paths.join(", ")}`)
  const loaded: unknown = await import(only)
  if (!isBotLaneHook(loaded)) throw new Error(`the bot lane hook ${only} does not export ${HOOK_FUNCTIONS.join(", ")}`)
  return loaded
}

function derived(controlToken: string, purpose: string): string {
  return createHmac("sha256", controlToken).update(`control-conformance bot lane ${purpose}`).digest("hex")
}

export function botLaneSecrets(controlToken: string): BotLaneSecrets {
  return { adapterPassword: derived(controlToken, "adapter password"), kek: derived(controlToken, "kek") }
}
