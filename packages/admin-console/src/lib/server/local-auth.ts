import { hash, verify } from "@node-rs/argon2"
import { z } from "zod"
import { PasswordScreen } from "#lib/server/password-screen.ts"
import { BreachedPasswordLookup } from "#lib/server/breached-password-lookup.ts"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

const UNASSIGNED_CODE_POINT = /\p{Cn}/u
const NORMALISATION_FORM = "NFC"

export namespace LocalAuth {
  export const MIN_PASSWORD_LENGTH = 12
  export const MAX_PASSWORD_LENGTH = 128
  export const MAX_PASSWORD_INPUT_LENGTH = 1024
  export const LOCAL_ADMIN_GROUP = ReservedGroups.LOCAL_ADMIN_GROUP

  const ARGON2_OPTIONS = {
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  } as const

  export interface StoredPassword {
    readonly passwordHash: string
  }

  export const DECOY_PASSWORD = "constant-time-decoy-password-value"
  const decoyHash: Promise<string> = hash(DECOY_PASSWORD.normalize(NORMALISATION_FORM), ARGON2_OPTIONS)

  export function passwordLength(password: string): number {
    return Array.from(password.normalize(NORMALISATION_FORM)).length
  }

  export function passwordLengthError(password: string): string | null {
    const length = passwordLength(password)
    if (length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
    if (length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`
    return null
  }

  export const newPasswordSchema = z
    .string()
    .max(MAX_PASSWORD_INPUT_LENGTH)
    .superRefine((password, ctx) => {
      const error = passwordLengthError(password)
      if (error) ctx.addIssue({ code: "custom", message: error })
    })

  export async function passwordPolicyError(
    password: unknown,
    context: { readonly email?: string; readonly pciMode?: boolean } = {},
  ): Promise<string | null> {
    if (typeof password !== "string" || password.length === 0) return "Password is required."
    if (password.length > MAX_PASSWORD_INPUT_LENGTH)
      return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`
    if (UNASSIGNED_CODE_POINT.test(password)) {
      return "The password contains characters that are not assigned in Unicode. Choose a different password."
    }
    const composition = context.pciMode === true ? Tenant.pciPasswordCompositionError(password) : null
    const offline =
      passwordLengthError(password) ?? composition ?? (await PasswordScreen.rejectionReason(password, context))
    if (offline) return offline
    return (await BreachedPasswordLookup.isBreached(normalisePassword(password)))
      ? PasswordScreen.COMPROMISED_MESSAGE
      : null
  }

  export function normalisePassword(password: string): string {
    return password.normalize(NORMALISATION_FORM)
  }

  export async function hashPassword(password: string): Promise<{ passwordHash: string }> {
    return { passwordHash: await hash(normalisePassword(password), ARGON2_OPTIONS) }
  }

  async function verifies(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password)
    } catch {
      return false
    }
  }

  export async function matchPassword(stored: StoredPassword | null, password: string): Promise<boolean> {
    const matched = await verifies(stored?.passwordHash ?? (await decoyHash), normalisePassword(password))
    return stored !== null && matched
  }
}
