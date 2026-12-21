import { fetchEngine } from "./engine-fetch"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { connectionTransport, type EngineFetch } from "../enterprise/enrollment-core"
import type { AgentConnection } from "./agent-server"
import { StartupGuidance } from "./startup-guidance"

const ENROLMENT_STATUS_TIMEOUT_MS = 10_000

const engineFetch: EngineFetch = async (url, init) => {
  const response = await fetchEngine(url, init)
  return { status: response.status, body: response.body }
}

export type StartupProblemInput = {
  readonly failure: string
  readonly engineFailure: string | undefined
  readonly connection: () => Promise<AgentConnection>
  readonly request?: EngineFetch
  readonly timeoutMs?: number
}

async function enrolmentOf(
  connection: () => Promise<AgentConnection>,
  request: EngineFetch,
  timeoutMs: number,
): Promise<Extract<StartupGuidance.Problem, { kind: "settings" }>["enrolment"]> {
  const status = await EngineEnrollment.client(connectionTransport(connection, request, timeoutMs))
    .status()
    .catch(() => null)
  if (!status?.ok) return undefined
  const { state, consoleUrl, consoleHost } = status.value
  return { state, consoleUrl, consoleHost }
}

export async function startupProblem(input: StartupProblemInput): Promise<StartupGuidance.Problem> {
  if (input.engineFailure) return { kind: "engine", reason: input.engineFailure }
  if (!StartupGuidance.needsEnrolmentStatus(input.failure)) return { kind: "settings", code: input.failure }
  const enrolment = await enrolmentOf(
    input.connection,
    input.request ?? engineFetch,
    input.timeoutMs ?? ENROLMENT_STATUS_TIMEOUT_MS,
  )
  return enrolment ? { kind: "settings", code: input.failure, enrolment } : { kind: "settings", code: input.failure }
}
