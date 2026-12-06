import { randomUUID } from "node:crypto"
import { z } from "zod"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { COMMUNITY_TOKEN_AUDIENCE } from "@vindcom/platform-core/auth/community-clients"
import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"
import { env } from "#runtime-env"
import { ApiError } from "./api-utils"
import type { AuthContext } from "./auth"
import { ConsoleAssertionKeys } from "./console-assertion-keys"
import { CONSOLE_ASSISTANT_CLIENT_ID } from "./console-client-ids"
import { resolveGatewayPrincipal, type GatewayPrincipal } from "./gateway-chat-token"

export namespace ConsoleGatewayAssertion {
  export const HEADER = "x-ellmgate-console-assertion"
  export const TYP = "console-assertion+jwt"
  export const AUDIENCE = COMMUNITY_TOKEN_AUDIENCE
  export const TTL_SECONDS = 30

  export const Binding = z.strictObject({
    method: z.string().regex(/^[A-Z]{3,7}$/),
    path: z
      .string()
      .max(512)
      .regex(/^\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/),
  })
  export type Binding = z.infer<typeof Binding>

  export function claims(
    principal: GatewayPrincipal,
    binding: Binding,
    now: number,
    jti: string,
  ): Record<string, unknown> {
    const bound = Binding.parse(binding)
    return {
      iss: principal.issuer,
      sub: principal.subject,
      tid: principal.tenantId,
      groups: [...principal.groups],
      ...(principal.email ? { email: principal.email } : {}),
      auth_time: principal.authTime,
      aud: AUDIENCE,
      client_id: principal.clientId,
      [CredentialVersion.CLAIM]: principal.credentialVersion,
      jti,
      htm: bound.method,
      htp: bound.path,
      iat: now,
      exp: now + TTL_SECONDS,
    }
  }

  export async function sign(principal: GatewayPrincipal, binding: Binding): Promise<string> {
    const key = await ConsoleAssertionKeys.signingKey(principal.tenantId)
    if (!key) {
      throw new ApiError(
        503,
        "The console assistant assertion key has not been published to the gateway yet.",
        "gateway_not_configured",
      )
    }
    const now = Math.floor(nowMs() / 1000)
    return ConsoleAssertionKeys.signJwt(key, claims(principal, binding, now, randomUUID()), TYP)
  }
}

export type GatewayCredentials = {
  readonly serviceToken: string
  readonly assert: (binding: ConsoleGatewayAssertion.Binding) => Promise<string>
}

function configuredServiceToken(): string {
  return env().CONSOLE_TO_GATEWAY_TOKEN?.trim() ?? ""
}

export async function consoleAssistantGatewayReady(tenantId: string): Promise<boolean> {
  if (!configuredServiceToken()) return false
  return ConsoleAssertionKeys.hasActiveKey(tenantId)
}

function consoleServiceToken(): string {
  const token = configuredServiceToken()
  if (!token) {
    throw new ApiError(
      503,
      "The console assistant needs the console to gateway service credential (CONSOLE_TO_GATEWAY_TOKEN).",
      "gateway_not_configured",
    )
  }
  return token
}

export function consoleAssistantGateway(auth: AuthContext): GatewayCredentials {
  return {
    serviceToken: consoleServiceToken(),
    assert: async (binding) =>
      ConsoleGatewayAssertion.sign(await resolveGatewayPrincipal(auth, CONSOLE_ASSISTANT_CLIENT_ID), binding),
  }
}
