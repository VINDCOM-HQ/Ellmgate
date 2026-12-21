import { error, redirect } from "@sveltejs/kit"
import { ApiError } from "#lib/server/api-utils.ts"
import { PermissionGate } from "./permission-gate"

const SIGNED_OUT = 401
const FORBIDDEN = 403

export function requirePagePermission(flags: Readonly<Record<string, boolean>>, permission: string): void {
  if (PermissionGate.verdict(flags, [permission]) !== "allowed") error(FORBIDDEN, "Access denied")
}

export function asPageAuthFailure(cause: unknown, url: URL): never {
  if (cause instanceof ApiError && cause.status === SIGNED_OUT) {
    redirect(303, `/login?returnUrl=${encodeURIComponent(`${url.pathname}${url.search}`)}`)
  }
  if (cause instanceof ApiError && cause.status === FORBIDDEN) {
    error(FORBIDDEN, "Access denied")
  }
  throw cause
}

export async function guardPageLoad<T>(url: URL, load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (cause) {
    return asPageAuthFailure(cause, url)
  }
}
