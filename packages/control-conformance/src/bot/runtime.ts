import type { ConsoleClient } from "../stack/console-client"
import { consoleUrl, gatewayUrl } from "../stack/launch"
import { stackKey } from "../stack/ports"
import type { StackState } from "../stack/state"
import {
  type BotAvailability,
  type BotLaneEnvironment,
  type BotLaneHook,
  type BotOwner,
  type BotRun,
  type BotSession,
  botLaneSecrets,
  loadBotLane,
  NO_BOT_LANE_REASON,
} from "./lane"

export type BotLaneRuntime = {
  readonly availability: BotAvailability
  readonly start: (bot: unknown, run: BotRun) => Promise<BotSession>
}

export type StackView = {
  readonly repoRoot: string
  readonly dir: string
  readonly logDir: string
  readonly state: StackState
}

export function botLaneEnvironment(stack: StackView, preCommit: boolean): BotLaneEnvironment {
  return {
    repoRoot: stack.repoRoot,
    stateDir: stack.dir,
    logDir: stack.logDir,
    consoleUrl: consoleUrl(stack.state),
    gatewayUrl: gatewayUrl(stack.state),
    ports: { console: stack.state.ports.console, gateway: stack.state.ports.gateway, bot: stack.state.ports.bot },
    stackKey: stackKey(stack.dir),
    secrets: botLaneSecrets(stack.state.secrets.controlToken),
    clockOffsetMs: () => stack.state.clockOffsetMs,
    preCommit,
    platform: process.platform,
  }
}

export function ownerCaller(client: ConsoleClient): BotOwner {
  return { call: (method, path, body) => client.call(method, path, body) }
}

export const UNAVAILABLE: BotLaneRuntime = {
  availability: { available: false, reason: NO_BOT_LANE_REASON },
  start: async () => {
    throw new Error(NO_BOT_LANE_REASON)
  },
}

export async function botLaneRuntime(
  hook: BotLaneHook | null,
  environment: BotLaneEnvironment,
  owner: BotOwner,
): Promise<BotLaneRuntime> {
  if (hook === null) return UNAVAILABLE
  const availability = await hook.availability(environment).catch((error: unknown) => ({
    available: false as const,
    reason: `the bot lane could not check its runtime: ${error instanceof Error ? error.message : String(error)}`,
  }))
  if (!availability.available)
    return {
      availability,
      start: async () => {
        throw new Error(availability.reason)
      },
    }
  return { availability, start: (bot, run) => hook.start(environment, owner, bot, run) }
}

export async function loadBotLaneRuntime(stack: StackView, client: ConsoleClient, preCommit: boolean) {
  return botLaneRuntime(await loadBotLane(stack.repoRoot), botLaneEnvironment(stack, preCommit), ownerCaller(client))
}
