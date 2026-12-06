import { License } from "@vindcom/platform-core/schemas/license"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"
import { requestClientAddress } from "#lib/server/client-address.ts"

function usableConsoleUrl(candidate: string | null | undefined): string | undefined {
  const trimmed = candidate?.trim()
  if (!trimmed) return undefined
  return License.HttpUrlSchema.safeParse(trimmed).success ? trimmed : undefined
}

export function resolveAdminConsoleUrl(request: Request, fallbackAdminConsoleUrl?: string): string | undefined {
  return usableConsoleUrl(request.headers.get("origin")) ?? usableConsoleUrl(fallbackAdminConsoleUrl)
}

export type ActivationAttributionPayload = {
  registrantEmail: string
  companyName: string
  adminConsoleIp: string
  adminConsoleUrl?: string
  adminConsoleVersion: string
}

export function buildActivationAttributionPayload(
  request: Request,
  params: { email: string; companyName: string; fallbackAdminConsoleUrl?: string },
): ActivationAttributionPayload {
  return {
    registrantEmail: params.email,
    companyName: params.companyName,
    adminConsoleIp: requestClientAddress(request),
    adminConsoleUrl: resolveAdminConsoleUrl(request, params.fallbackAdminConsoleUrl),
    adminConsoleVersion: resolveAdminConsoleVersion(),
  }
}
