import type { Dispatcher } from "undici"
import { fetchEngine } from "./engine-fetch"
import { zSignInStatus } from "@ellmgate-ai/sdk/engine-zod"
import { z } from "zod"
import { IdpRefusal } from "@vindcom/platform-core/auth/idp-refusal"
import { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import type { AgentConnection } from "./agent-server"
import { sessionExpiryCode } from "./session-expiry"
import { engineHeadersWithoutWorkspace, engineUrl } from "./engine-v1"
import { enrolmentRefusalOf, type EnrolmentRefusal } from "./enrolment-refusal"

export type BearerRequest = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; dispatcher?: Dispatcher },
) => Promise<{ ok: boolean; status: number; text?: () => Promise<string> }>

const SignInReply = z.strictObject({ data: zSignInStatus })

export class RuntimeBearerError extends Error {
  constructor(
    readonly status: number,
    readonly code: Reauthentication.Code | null = null,
    readonly enrolment: EnrolmentRefusal | null = null,
  ) {
    super(`Agent authentication failed (${status})`)
  }
}

export type HostClientIdentity = { agentType: "vscode"; agentVersion: string }

const EXPLAINED_STATUSES: ReadonlySet<number> = new Set([401, 403, 409])

async function refusal(response: Awaited<ReturnType<BearerRequest>>): Promise<RuntimeBearerError> {
  const body = EXPLAINED_STATUSES.has(response.status) && response.text ? await response.text().catch(() => "") : ""
  return new RuntimeBearerError(
    response.status,
    sessionExpiryCode(response.status, body),
    enrolmentRefusalOf(response.status, body),
  )
}

function jsonHeaders(connection: AgentConnection): Record<string, string> {
  return engineHeadersWithoutWorkspace(connection, {
    Accept: "application/json",
    "Content-Type": "application/json",
  })
}

export async function updateRuntimeBearer(
  connection: AgentConnection,
  bearer: string,
  request: BearerRequest = fetchEngine,
  client?: HostClientIdentity,
  interactive = false,
  authenticatedAt?: string,
): Promise<void> {
  const response = await request(engineUrl(connection, "/sign-in"), {
    method: "PUT",
    headers: jsonHeaders(connection),
    body: JSON.stringify(
      client ? Reauthentication.handOffBody(bearer, client, interactive, authenticatedAt) : { bearer },
    ),
    dispatcher: connection.dispatcher,
  })
  if (!response.ok) throw await refusal(response)
  const text = response.status === 200 && response.text ? await response.text().catch(() => "") : ""
  if (!SignInReply.safeParse(parseJson(text)).success) throw new RuntimeBearerError(response.status)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function signOutRuntime(
  connection: AgentConnection,
  request: BearerRequest = fetchEngine,
  endReason?: Reauthentication.EndReason,
): Promise<void> {
  const response = await request(engineUrl(connection, "/sign-in", Reauthentication.signOutQuery(endReason)), {
    method: "DELETE",
    headers: engineHeadersWithoutWorkspace(connection, { Accept: "application/json" }),
    dispatcher: connection.dispatcher,
  })
  if (response.ok) return
  throw await refusal(response)
}

export function refreshEndReason(source: IdpRefusal.Source, error: unknown): Reauthentication.EndReason | null {
  return IdpRefusal.classifyError(source, error) === "idp_refused" ? "idp_refused" : null
}
