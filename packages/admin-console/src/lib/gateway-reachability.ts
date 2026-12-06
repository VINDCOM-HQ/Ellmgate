import { z } from "zod"
import { holdsAny } from "#lib/access-permissions.ts"
import { consoleFetch, type ConsoleFetch } from "#lib/console-fetch.ts"
import { effectiveConsoleFlags } from "#lib/role-permission-catalogue.ts"

export const GATEWAY_READINESS_PATH = "/api/v1/system/gateway-readiness"
export const GATEWAY_SETUP_DOCS_URL = "https://docs.ellmgate.ai/deploy/docker-compose/#7-start-the-gateway"
const GATEWAY_READINESS_PERMISSIONS: readonly string[] = ["manage_platform"]

export const GatewayReadinessReply = z.strictObject({
  data: z.strictObject({ reachable: z.boolean() }),
})

export type GatewayReadinessReply = z.infer<typeof GatewayReadinessReply>

export function canSeeGatewayReadiness(permissionFlags: Record<string, boolean> | null | undefined): boolean {
  return holdsAny(effectiveConsoleFlags(permissionFlags ?? {}), GATEWAY_READINESS_PERMISSIONS)
}

export function showGatewayUnreachableNotice(
  permissionFlags: Record<string, boolean> | null | undefined,
  reachable: boolean | null,
): boolean {
  return reachable === false && canSeeGatewayReadiness(permissionFlags)
}

export async function fetchGatewayReachable(send: ConsoleFetch = consoleFetch): Promise<boolean | null> {
  try {
    const response = await send(GATEWAY_READINESS_PATH)
    if (!response.ok) return null
    const reply = GatewayReadinessReply.safeParse(await response.json().catch(() => null))
    return reply.success ? reply.data.data.reachable : null
  } catch {
    return null
  }
}
