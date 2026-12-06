import { z } from "zod"
import { errorMessageOf } from "@vindcom/platform-core/http/error-body"
import type { ConsoleFetch } from "#lib/console-fetch.ts"

export namespace UserRequests {
  export const PASSWORD_MIN_LENGTH = 12
  export const PASSWORD_MAX_LENGTH = 128

  const EnabledChange = z.object({ data: z.object({ enabled: z.boolean(), updatedAt: z.string().optional() }) })

  export type EnabledChange = { readonly enabled: boolean; readonly updatedAt?: string }

  export type Outcome = { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly message: string }

  function jsonRequest(method: "POST" | "PATCH", body: unknown): RequestInit {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  }

  async function outcomeOf(response: Response, fallback: string): Promise<Outcome> {
    const body: unknown = await response.json().catch(() => null)
    return response.ok ? { ok: true, body } : { ok: false, message: errorMessageOf(body, fallback) }
  }

  export function localAccountIssue(email: string, password: string): string | null {
    const trimmed = email.trim()
    if (trimmed.length < 3 || !trimmed.includes("@")) return "Enter a valid email address."
    const length = [...password].length
    if (length < PASSWORD_MIN_LENGTH) return `Temporary password must be at least ${PASSWORD_MIN_LENGTH} characters.`
    if (length > PASSWORD_MAX_LENGTH) return `Temporary password must be at most ${PASSWORD_MAX_LENGTH} characters.`
    return null
  }

  export async function createLocalUser(send: ConsoleFetch, email: string, password: string): Promise<Outcome> {
    const response = await send("/api/v1/users", jsonRequest("POST", { email: email.trim(), password }))
    return outcomeOf(response, "Failed to create user.")
  }

  export async function setEnabled(send: ConsoleFetch, userId: string, enabled: boolean): Promise<Outcome> {
    const response = await send(`/api/v1/users/${encodeURIComponent(userId)}`, jsonRequest("PATCH", { enabled }))
    return outcomeOf(response, "Update failed")
  }

  export function enabledChangeOf(body: unknown, requested: boolean): EnabledChange {
    const parsed = EnabledChange.safeParse(body)
    return parsed.success ? parsed.data.data : { enabled: requested }
  }

  export async function remove(send: ConsoleFetch, userId: string): Promise<Outcome> {
    const response = await send(`/api/v1/users/${encodeURIComponent(userId)}`, { method: "DELETE" })
    return outcomeOf(response, "Delete failed")
  }

  export async function assignPrimaryDepartment(
    send: ConsoleFetch,
    userId: string,
    departmentId: string,
  ): Promise<Outcome> {
    const response = await send(
      `/api/v1/users/${encodeURIComponent(userId)}/departments`,
      jsonRequest("PATCH", { departmentId }),
    )
    return outcomeOf(response, "Failed to assign department.")
  }
}
