import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EngineSignInSettings } from "@vindcom/platform-core/auth/engine-sign-in-settings"
import { engineHttpRequest } from "@ellmgate-ai/sdk/engine-http"
import { EnrollmentFlow } from "@vindcom/platform-core/enrollment/enrollment-flow"
import { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import type { Dispatcher } from "undici"
import type { AgentConnection } from "../panel/agent-server"
import { engineEndpoint } from "../panel/engine-v1"

const URI_PATH = "/enroll"
const TOKEN_FRAGMENT = "token="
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

export type VsCodeEnrollmentDeps = {
  readonly connection: () => Promise<AgentConnection>
  readonly request: EngineFetch
  readonly prompts: EnrollmentFlow.Prompts
  readonly restart: () => Promise<void>
  readonly endSession: () => Promise<void>
}

export type VsCodeEnrollment = {
  readonly enrol: (input: EnrollmentFlow.Input) => Promise<EnrollmentFlow.Outcome>
  readonly status: () => Promise<EngineEnrollment.Result<EngineEnrollment.Status>>
  readonly unenroll: () => Promise<EngineEnrollment.Result<EngineEnrollment.Unenrolled>>
}

export function createVsCodeEnrollment(deps: VsCodeEnrollmentDeps): VsCodeEnrollment {
  const client = EngineEnrollment.client(connectionTransport(deps.connection, deps.request))
  const flow = EnrollmentFlow.create({ client, prompts: deps.prompts, restart: deps.restart })
  return {
    enrol: flow.run,
    status: client.status,
    unenroll: async () => {
      const result = await client.unenroll("user")
      if (!result.ok) return result
      await deps.endSession()
      return result
    },
  }
}

export type UriParts = { readonly path: string; readonly query: string; readonly fragment: string }

export function inputFromUri(uri: UriParts): EnrollmentFlow.Input | null {
  if (uri.path !== URI_PATH || !uri.fragment.startsWith(TOKEN_FRAGMENT)) return null
  const params = new URLSearchParams(uri.query)
  const consoles = params.getAll("console")
  const keys = [...params.keys()]
  const [consoleUrl] = consoles
  if (consoles.length !== 1 || keys.length !== 1 || !consoleUrl) return null
  return { kind: "console", consoleUrl, token: uri.fragment.slice(TOKEN_FRAGMENT.length) }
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

export function warningMessage(warning: EnrollmentTarget.Warning): string {
  switch (warning) {
    case "idn":
      return "This address uses international characters and is shown in its ASCII (punycode) form. Make sure it is the address you expect."
    case "mixed_script":
      return "This address mixes letters from different alphabets, a common way to imitate a real address. Do not continue unless IT confirmed it."
    case "insecure":
      return "This address does not use HTTPS."
  }
}

export const INVALID_MESSAGES: Readonly<Record<EnrollmentTarget.Failure, string>> = {
  invalid_link: "This is not a valid enrolment link. Ask IT for a new one.",
  invalid_console: "The admin console address is not valid.",
  invalid_token: "The enrolment token is not valid.",
}

export function outcomeMessage(outcome: EnrollmentFlow.Outcome): { level: "info" | "error"; text: string } {
  switch (outcome.kind) {
    case "enrolled":
      return {
        level: "info",
        text: outcome.restartRequired
          ? "This device is enrolled. Reload the window to sign in with your organisation."
          : "This device is enrolled.",
      }
    case "declined":
      return { level: "info", text: "Enrolment cancelled. Nothing was saved." }
    case "busy":
      return { level: "info", text: "Another enrolment is already waiting for your answer." }
    case "invalid":
      return { level: "error", text: INVALID_MESSAGES[outcome.error] }
    case "failed":
      return { level: "error", text: EngineEnrollment.messageFor(outcome.code) }
  }
}
