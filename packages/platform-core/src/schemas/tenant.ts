import z from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export namespace Tenant {
  export const MIN_IDLE_TIMEOUT_MINUTES = 1
  export const MAX_IDLE_TIMEOUT_MINUTES = 480
  export const PCI_MAX_CONSOLE_IDLE_TIMEOUT_MINUTES = 15
  export const DEFAULT_CONSOLE_IDLE_TIMEOUT_MINUTES = 30

  export const IdleTimeoutMinutes = z.number().int().min(MIN_IDLE_TIMEOUT_MINUTES).max(MAX_IDLE_TIMEOUT_MINUTES)

  export function effectiveConsoleIdleTimeoutMinutes(input: {
    readonly consoleIdleTimeoutMinutes: number | null | undefined
    readonly pciMode: boolean | null | undefined
  }): number {
    const configured = input.consoleIdleTimeoutMinutes ?? DEFAULT_CONSOLE_IDLE_TIMEOUT_MINUTES
    const bounded = Math.min(MAX_IDLE_TIMEOUT_MINUTES, Math.max(MIN_IDLE_TIMEOUT_MINUTES, configured))
    return input.pciMode === true ? Math.min(bounded, PCI_MAX_CONSOLE_IDLE_TIMEOUT_MINUTES) : bounded
  }

  export function pciPasswordCompositionError(password: string): string | null {
    if (/\p{L}/u.test(password) && /\p{Nd}/u.test(password)) return null
    return "Passwords must contain at least one letter and one digit."
  }

  export const Info = z
    .object({
      id: z.string().uuid(),
      name: z.string().min(1).max(255),
      slug: z
        .string()
        .regex(/^[a-z0-9-]+$/)
        .min(1)
        .max(63),
      entraDirectoryId: z.string().uuid(),
      idpType: z.enum(["entra", "oidc", "okta", "auth0", "keycloak", "google"]).default("entra"),
      idpDirectoryId: z.string().min(1),
      enabled: z.boolean().default(true),
      configTtlHours: z.number().int().min(1).max(8760).default(72),
      configSigningPublicKey: ConfigSignature.PublicKey.optional(),
      consoleIdleTimeoutMinutes: IdleTimeoutMinutes.default(DEFAULT_CONSOLE_IDLE_TIMEOUT_MINUTES),
      consoleAbsoluteTimeoutHours: z.number().int().min(0).max(720).default(8),
      agentIdleTimeoutMinutes: IdleTimeoutMinutes.default(60),
      agentAbsoluteTimeoutHours: z.number().int().min(0).max(720).default(24),
      pciMode: z.boolean().default(false),
      defaultPersonaName: z.string().max(128).nullable().optional(),
      consoleAssistantPersonaName: z.string().max(128).nullable().optional(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "Tenant" })

  export type Info = z.infer<typeof Info>

  export const Create = Info.pick({
    name: true,
    slug: true,
    entraDirectoryId: true,
  })
  export type Create = z.infer<typeof Create>

  export const Update = Info.pick({
    name: true,
    slug: true,
    enabled: true,
    consoleIdleTimeoutMinutes: true,
    consoleAbsoluteTimeoutHours: true,
    agentIdleTimeoutMinutes: true,
    agentAbsoluteTimeoutHours: true,
    pciMode: true,
    defaultPersonaName: true,
    consoleAssistantPersonaName: true,
  }).partial()
  export type Update = z.infer<typeof Update>
}
