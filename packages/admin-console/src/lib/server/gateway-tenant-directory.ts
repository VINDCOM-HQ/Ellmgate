import { z } from "zod"
import { issuesValidationError } from "@vindcom/platform-core/http/api-error"

const TenantDirectoryId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)

export function parseTenantDirectoryId(raw: string | undefined): string {
  const parsed = TenantDirectoryId.safeParse(raw)
  if (!parsed.success) {
    throw issuesValidationError(parsed.error)
  }
  return parsed.data
}

export function withNoStore(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set("Cache-Control", "no-store")
  return new Response(response.body, { status: response.status, headers })
}
