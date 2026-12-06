import { randomInt } from "node:crypto"

export namespace TemporaryPassword {
  export const LENGTH = 20
  export const TTL_HOURS = 72
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"

  export type ResetTarget = {
    readonly id: string
    readonly authSource: string
    readonly isOwner: boolean
    readonly isServiceAccount: boolean
    readonly isAdmin: boolean
    readonly enabled: boolean
  }

  export type ResetContext = {
    readonly authMode: "local" | "oidc"
    readonly hasInteractiveSession: boolean
    readonly actorUserUuid: string | null
    readonly actorIsOwner: boolean
    readonly target: ResetTarget
  }

  export type Refusal = {
    readonly status: 400 | 403 | 409
    readonly code: string
    readonly message: string
  }

  export function generate(): string {
    return Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")
  }

  export function expiresAt(issuedAt: Date): Date {
    return new Date(issuedAt.getTime() + TTL_HOURS * 60 * 60 * 1000)
  }

  export function isExpired(
    input: { readonly mustChangePassword: boolean; readonly expiresAt: Date | null },
    now: Date,
  ): boolean {
    return input.mustChangePassword && input.expiresAt !== null && input.expiresAt.getTime() <= now.getTime()
  }

  export function resetRefusal(context: ResetContext): Refusal | null {
    if (context.authMode !== "local") {
      return {
        status: 403,
        code: "local_auth_required",
        message: "Password resets are only available when users sign in with local accounts.",
      }
    }
    if (!context.hasInteractiveSession) {
      return {
        status: 403,
        code: "session_required",
        message: "Resetting a password requires an interactive console session.",
      }
    }
    if (context.actorUserUuid !== null && context.actorUserUuid === context.target.id) {
      return {
        status: 400,
        code: "self_reset",
        message: "Use Change password to change your own password.",
      }
    }
    if (context.target.isOwner) {
      return {
        status: 403,
        code: "owner_reset",
        message: "The owner account cannot be reset here. The owner can sign in with the recovery key.",
      }
    }
    if (context.target.isServiceAccount || context.target.authSource !== "local") {
      return {
        status: 400,
        code: "not_local_account",
        message: "Only local accounts that sign in with a password can be reset.",
      }
    }
    if (!context.target.enabled) {
      return {
        status: 409,
        code: "user_disabled",
        message: "This account is disabled. Enable it before resetting its password.",
      }
    }
    if (context.target.isAdmin && !context.actorIsOwner) {
      return {
        status: 403,
        code: "owner_required",
        message: "Only the owner can reset another administrator's password.",
      }
    }
    return null
  }
}
