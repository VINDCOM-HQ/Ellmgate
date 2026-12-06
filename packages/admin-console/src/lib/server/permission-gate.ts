import { effectiveConsoleFlags } from "#lib/role-permission-catalogue.ts"
import { ApiError } from "./api-utils"

export namespace PermissionGate {
  export const CONSOLE_ACCESS_REQUIRED_CODE = "console_access_required"
  export const CONSOLE_ACCESS_REQUIRED_MESSAGE =
    "Managing the platform needs a role with console access. This account can use Ellmgate apps only."

  export type Verdict = "allowed" | "console_access_required" | "missing_permission"

  export type RolePermissions = { readonly permissions: unknown }

  export function mergedFlags(roles: readonly RolePermissions[]): Record<string, boolean> {
    return Object.fromEntries(
      roles
        .flatMap((role) => Object.entries((role.permissions ?? {}) as Record<string, unknown>))
        .filter(([, value]) => value === true)
        .map(([key]) => [key, true]),
    )
  }

  export function verdict(flags: Readonly<Record<string, boolean>>, required: readonly string[]): Verdict {
    const effective = effectiveConsoleFlags(flags)
    if (required.some((permission) => effective[permission] === true)) return "allowed"
    if (required.some((permission) => flags[permission] === true)) return "console_access_required"
    return "missing_permission"
  }

  export function refusal(outcome: Exclude<Verdict, "allowed">, required: readonly string[]): ApiError {
    const details = { permission: required.join(" | ") }
    return outcome === "console_access_required"
      ? new ApiError(403, CONSOLE_ACCESS_REQUIRED_MESSAGE, CONSOLE_ACCESS_REQUIRED_CODE, { details })
      : new ApiError(403, "Insufficient permissions", "forbidden", { details })
  }
}
