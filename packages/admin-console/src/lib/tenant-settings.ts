import { z } from "zod"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { SessionTimeoutPolicy } from "./session-timeout-policy"
import { canManage } from "./access-permissions"

export namespace TenantSettings {
  export interface Values {
    readonly name: string
    readonly slug: string
    readonly enabled: boolean
    readonly consoleIdleTimeoutMinutes: number
    readonly consoleAbsoluteTimeoutHours: number
    readonly agentIdleTimeoutMinutes: number
    readonly agentAbsoluteTimeoutHours: number
    readonly pciMode: boolean
  }

  export const PATH = "/api/v1/tenant"
  export const CONSOLE_IDLE_MIN_MINUTES = Tenant.MIN_IDLE_TIMEOUT_MINUTES
  export const CONSOLE_IDLE_SLIDER_MAX_MINUTES = 120
  export const PCI_MAX_CONSOLE_IDLE_MINUTES = Tenant.PCI_MAX_CONSOLE_IDLE_TIMEOUT_MINUTES

  export const DISABLE_CONFIRMATION = {
    title: "Disable tenant",
    message:
      "Disabling the tenant stops all AI traffic: the gateway refuses every AI request from agents, apps and integration keys until you enable it again. The admin console stays available so you can turn it back on.",
    confirmLabel: "Disable tenant",
    variant: "danger",
  } as const

  const Loaded = z.object({
    name: z.string(),
    slug: z.string(),
    enabled: z.boolean().optional(),
    consoleIdleTimeoutMinutes: z.number().nullable().optional(),
    consoleAbsoluteTimeoutHours: z.number().nullable().optional(),
    agentIdleTimeoutMinutes: z.number().nullable().optional(),
    agentAbsoluteTimeoutHours: z.number().nullable().optional(),
    pciMode: z.boolean().nullable().optional(),
  })

  export function fromApi(raw: unknown): Values {
    const data = Loaded.parse(raw)
    return {
      name: data.name,
      slug: data.slug,
      enabled: data.enabled !== false,
      consoleIdleTimeoutMinutes: data.consoleIdleTimeoutMinutes ?? Tenant.DEFAULT_CONSOLE_IDLE_TIMEOUT_MINUTES,
      consoleAbsoluteTimeoutHours: SessionTimeoutPolicy.consoleAbsoluteHours(data.consoleAbsoluteTimeoutHours),
      agentIdleTimeoutMinutes: SessionTimeoutPolicy.agentIdleMinutes(data.agentIdleTimeoutMinutes),
      agentAbsoluteTimeoutHours: SessionTimeoutPolicy.agentAbsoluteHours(data.agentAbsoluteTimeoutHours),
      pciMode: data.pciMode === true,
    }
  }

  export function needsDisableConfirmation(savedEnabled: boolean, nextEnabled: boolean): boolean {
    return savedEnabled && !nextEnabled
  }

  export function payload(values: Values): Omit<Values, "slug"> {
    return {
      name: values.name,
      enabled: values.enabled,
      consoleIdleTimeoutMinutes: values.consoleIdleTimeoutMinutes,
      consoleAbsoluteTimeoutHours: values.consoleAbsoluteTimeoutHours,
      agentIdleTimeoutMinutes: values.agentIdleTimeoutMinutes,
      agentAbsoluteTimeoutHours: values.agentAbsoluteTimeoutHours,
      pciMode: values.pciMode,
    }
  }

  export function consoleIdleMaxMinutes(pciMode: boolean): number {
    return pciMode ? PCI_MAX_CONSOLE_IDLE_MINUTES : CONSOLE_IDLE_SLIDER_MAX_MINUTES
  }

  export function withPciMode(values: Values, enabled: boolean): Values {
    return {
      ...values,
      pciMode: enabled,
      consoleIdleTimeoutMinutes: enabled
        ? Math.min(values.consoleIdleTimeoutMinutes, PCI_MAX_CONSOLE_IDLE_MINUTES)
        : values.consoleIdleTimeoutMinutes,
    }
  }

  export function canSave(flags: Readonly<Record<string, boolean>> | undefined): boolean {
    return canManage(flags ?? {}, "platform")
  }

  export function saveRequest(values: Values): RequestInit {
    return {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload(values)),
    }
  }
}
