import { z } from "zod"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"

export namespace SessionTimeoutPolicy {
  export const MIN_ABSOLUTE_HOURS = 1
  export const MAX_ABSOLUTE_HOURS = 720
  export const CONSOLE_SLIDER_MAX_ABSOLUTE_HOURS = 24
  export const AGENT_SLIDER_MAX_ABSOLUTE_HOURS = 168
  export const DEFAULT_CONSOLE_ABSOLUTE_HOURS = 8
  export const DEFAULT_AGENT_ABSOLUTE_HOURS = 24
  export const DEFAULT_AGENT_IDLE_MINUTES = 60

  export const ABSOLUTE_TIMEOUT_MESSAGE = `Session duration must be a whole number of hours from ${MIN_ABSOLUTE_HOURS} to ${MAX_ABSOLUTE_HOURS}. Every session has a maximum lifetime.`

  export const AbsoluteTimeoutHours = z
    .number()
    .int({ error: ABSOLUTE_TIMEOUT_MESSAGE })
    .min(MIN_ABSOLUTE_HOURS, { error: ABSOLUTE_TIMEOUT_MESSAGE })
    .max(MAX_ABSOLUTE_HOURS, { error: ABSOLUTE_TIMEOUT_MESSAGE })

  function inRangeOr(value: number | null | undefined, min: number, max: number, fallback: number): number {
    return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback
  }

  export function consoleAbsoluteHours(stored: number | null | undefined): number {
    return inRangeOr(stored, MIN_ABSOLUTE_HOURS, MAX_ABSOLUTE_HOURS, DEFAULT_CONSOLE_ABSOLUTE_HOURS)
  }

  export function agentAbsoluteHours(stored: number | null | undefined): number {
    return inRangeOr(stored, MIN_ABSOLUTE_HOURS, MAX_ABSOLUTE_HOURS, DEFAULT_AGENT_ABSOLUTE_HOURS)
  }

  export function agentIdleMinutes(stored: number | null | undefined): number {
    return inRangeOr(stored, Tenant.MIN_IDLE_TIMEOUT_MINUTES, Tenant.MAX_IDLE_TIMEOUT_MINUTES, DEFAULT_AGENT_IDLE_MINUTES)
  }

  export function agentTimeouts(stored: {
    readonly agentIdleTimeoutMinutes: number | null | undefined
    readonly agentAbsoluteTimeoutHours: number | null | undefined
  }): { agentIdleTimeoutMinutes: number; agentAbsoluteTimeoutHours: number } {
    return {
      agentIdleTimeoutMinutes: agentIdleMinutes(stored.agentIdleTimeoutMinutes),
      agentAbsoluteTimeoutHours: agentAbsoluteHours(stored.agentAbsoluteTimeoutHours),
    }
  }

  export function formatAbsoluteHours(hours: number): string {
    if (hours < 24) return `${hours}h`
    const days = Math.floor(hours / 24)
    const rem = hours % 24
    return rem > 0 ? `${days}d ${rem}h` : `${days}d`
  }
}
