import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EngineSignInSettings } from "@vindcom/platform-core/auth/engine-sign-in-settings"
import { engineHttpRequest } from "@ellmgate-ai/sdk/engine-http"
import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import type { Dispatcher } from "undici"
import type { AgentConnection } from "../panel/agent-server"
import { engineEndpoint } from "../panel/engine-v1"

const MAX_REPLY_BYTES = EngineEnrollment.MAX_REPLY_BYTES

export type EngineFetch = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body?: string
    dispatcher?: Dispatcher
    signal?: AbortSignal
  },
) => Promise<{ status: number; body: ReadableStream<Uint8Array> | null }>

async function readCapped(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return ""
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  const state = { size: 0 }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    state.size += value.byteLength
    if (state.size > MAX_REPLY_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new Error("engine reply too large")
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

export function connectionTransport(
  connection: () => Promise<AgentConnection>,
  request: EngineFetch,
  timeoutMs?: number,
): EngineEnrollment.Transport {
  return async (engineRequest) => {
    const current = await connection()
    const planned = EngineEnrollment.httpRequest(engineEndpoint(current), engineRequest)
    const response = await request(planned.url, {
      method: planned.method,
      headers: { ...planned.headers },
      body: planned.body,
      dispatcher: current.dispatcher,
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
    })
    return EngineEnrollment.replyFromHttp(engineRequest, {
      status: response.status,
      body: await readCapped(response.body),
    })
  }
}

export function signInSettingsTransport(
  connection: () => Promise<AgentConnection>,
  request: EngineFetch,
  timeoutMs?: number,
): EngineSignInSettings.Transport {
  return async (engineRequest) => {
    const current = await connection()
    const planned = engineHttpRequest(engineEndpoint(current), {
      method: engineRequest.method,
      path: engineRequest.path,
    })
    const response = await request(planned.url, {
      method: planned.method,
      headers: { ...planned.headers },
      dispatcher: current.dispatcher,
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
    })
    return { status: response.status, body: await readCapped(response.body) }
  }
}

export const ENROLMENT_NEEDS_ADMINISTRATOR =
  "Enrolment needs administrator rights. Ask your IT administrator to enrol this device."

const ENROLMENT_URI_PATH = "/enroll"

export function isEnrolmentUri(path: string): boolean {
  return path === ENROLMENT_URI_PATH
}

export type VsCodeEnrollmentDeps = {
  readonly connection: () => Promise<AgentConnection>
  readonly request: EngineFetch
}

export type VsCodeEnrollment = {
  readonly status: () => Promise<EngineEnrollment.Result<EngineEnrollment.Status>>
}

export function createVsCodeEnrollment(deps: VsCodeEnrollmentDeps): VsCodeEnrollment {
  const client = EngineEnrollment.client(connectionTransport(deps.connection, deps.request))
  return { status: client.status }
}

const STATE_LABELS: Readonly<Record<EngineEnrollment.Status["state"], string>> = {
  unenrolled: "Not enrolled",
  enrolled: "Enrolled",
  mismatch: "Enrolled to a different deployment",
  revoked: "Revoked",
  pending: "Waiting for confirmation",
}

const SOURCE_LABELS: Readonly<Record<NonNullable<EngineEnrollment.Status["source"]>, string>> = {
  user: "You",
  mdm: "Your organisation (managed)",
}

function describeUserKey(userKey: EngineEnrollment.Status["userKey"]): string | null {
  if (!userKey) return null
  switch (userKey.state) {
    case "active":
      if (userKey.binding !== "machine_attested") return "Asserted (not proof of an enrolled device)"
      return userKey.attestedAgeSeconds === undefined
        ? "Machine-attested"
        : `Machine-attested (attested ${Math.floor(userKey.attestedAgeSeconds / 60)} min ago)`
    case "none":
      return "Not registered yet"
    case "blocked":
      return "Access to this device was removed"
    case "cap_reached":
      return "This device has reached its user limit"
  }
}

export function describeStatus(status: EngineEnrollment.Status): string[] {
  const deviceKey = describeUserKey(status.userKey)
  const fingerprint = status.deploymentFingerprint
    ? EnrollmentTarget.formatFingerprint(status.deploymentFingerprint)
    : null
  return [
    `Status: ${STATE_LABELS[status.state]}`,
    ...(status.consoleHost ? [`Admin console: ${status.consoleHost}`] : []),
    ...(fingerprint ? [`Deployment fingerprint: ${fingerprint}`] : []),
    ...(status.source ? [`Enrolled by: ${SOURCE_LABELS[status.source]}`] : []),
    ...(status.enrolledAt ? [`Enrolled at: ${status.enrolledAt}`] : []),
    ...(deviceKey ? [`Device key: ${deviceKey}`] : []),
  ]
}
