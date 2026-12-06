import type { ConsoleFetchEvent, ConsoleHealth } from "#lib/console-fetch.ts"

export interface ConsoleHealthState {
  readonly status: ConsoleHealth
  readonly failures: number
}

const UNREACHABLE_AFTER_FAILURES = 2
const NOT_MODIFIED = 304

export const INITIAL_CONSOLE_HEALTH: ConsoleHealthState = { status: "ok", failures: 0 }

export function nextConsoleHealth(state: ConsoleHealthState, event: ConsoleFetchEvent): ConsoleHealthState {
  if (event.kind === "network_error") {
    const failures = state.failures + 1
    return { status: failures >= UNREACHABLE_AFTER_FAILURES ? "error" : state.status, failures }
  }
  if (event.kind !== "response") return state
  if (event.health) return { status: event.health, failures: 0 }
  const ok = event.status >= 200 && event.status < 300
  if (ok || event.status === NOT_MODIFIED) return { ...state, failures: 0 }
  return state
}
