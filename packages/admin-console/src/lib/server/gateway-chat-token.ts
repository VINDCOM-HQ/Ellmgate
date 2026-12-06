import { nowMs } from "@vindcom/admin-console-core/clock"
import { env } from "#runtime-env"
import { ApiError } from "./api-utils"
import { resolveDbUserIdForTenant } from "./gateway-user"
import { LocalTokens } from "./local-issuer-tokens"
import type { AuthContext } from "./auth"
import { AgentSessionAssurance } from "./agent-session-assurance"
import { IdentityProviderIssuer } from "./identity-provider-issuer"
import { resolveAuthMode } from "./auth-mode"
import { CredentialStateStore } from "./credential-state-store"
import { CredentialCheck } from "./credential-epoch"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"

async function chatAuthTime(auth: AuthContext): Promise<number> {
  if (auth.session) return Math.floor(auth.session.createdAt / 1000)
  if (auth.bearerAuthTime !== undefined) return auth.bearerAuthTime
  const required =
    resolveAuthMode() === "local" ||
    (await AgentSessionAssurance.readDeployment(await IdentityProviderIssuer.current())).requireAuthTime
  if (required || auth.bearerIssuedAt === undefined) {
    throw new ApiError(401, "Sign in again to continue", "reauthentication_required")
  }
  return auth.bearerIssuedAt
}

async function assertWithinAbsoluteTimeout(tenantId: string, authTime: number): Promise<void> {
  const hours = SessionTimeoutPolicy.agentAbsoluteHours(await AgentSessionAssurance.absoluteTimeoutHours(tenantId))
  if (Math.floor(nowMs() / 1000) - authTime >= hours * 3600) {
    throw new ApiError(401, "Your session has expired. Sign in again to continue.", "session_expired")
  }
}

async function chatCredentialVersion(auth: AuthContext): Promise<number> {
  if (auth.credentialVersion !== undefined) return auth.credentialVersion
  const state = await CredentialStateStore.read(auth.tenantId, auth.userId, auth.subjectSpace)
  if (CredentialCheck.idpCredential(state, auth.bearerIssuedAt) !== "current") {
    throw new ApiError(401, "Sign in again to continue", "reauthentication_required")
  }
  return state?.credentialVersion ?? 0
}

export type GatewayPrincipal = Omit<LocalTokens.AccessInput, "scope" | "ttlSeconds">

export type GatewayAccessTokenInput = {
  readonly clientId: string
  readonly ttlSeconds?: number
}

export async function resolveGatewayPrincipal(auth: AuthContext, clientId: string): Promise<GatewayPrincipal> {
  const subject = await resolveDbUserIdForTenant(auth.tenantId, auth.userId, auth.subjectSpace)
  if (!subject) {
    throw new ApiError(401, "Unable to resolve user for gateway access")
  }

  const authTime = await chatAuthTime(auth)
  await assertWithinAbsoluteTimeout(auth.tenantId, authTime)
  const credentialVersion = await chatCredentialVersion(auth)
  return {
    issuer: env().ADMIN_CONSOLE_URL,
    subject,
    tenantId: auth.tenantId,
    groups: auth.roles,
    email: auth.email,
    clientId,
    authTime,
    credentialVersion,
  }
}

export async function issueGatewayAccessToken(
  auth: AuthContext,
  input: GatewayAccessTokenInput,
): Promise<LocalTokens.Issued> {
  const principal = await resolveGatewayPrincipal(auth, input.clientId)
  return LocalTokens.issueAccessToken({
    ...principal,
    ...(input.ttlSeconds === undefined ? {} : { ttlSeconds: input.ttlSeconds }),
  })
}
