import { z } from "zod"
import type { ConsoleClient } from "../stack/console-client"
import { type EngineCaller, engineCall } from "./client"

export const ENROLMENT_PATH = "/api/v1/device-enrollment"
const AUTHORIZATIONS_PATH = `${ENROLMENT_PATH}/authorizations`

const Created = z.object({ data: z.object({ enrollmentLink: z.string().min(1) }).passthrough() }).passthrough()
const Deployment = z
  .object({ data: z.object({ deploymentFingerprint: z.string().regex(/^[0-9a-f]{32}$/) }).passthrough() })
  .passthrough()
const Prepared = z
  .object({
    data: z
      .object({
        flowId: z.string().min(1),
        enrollment: z.object({ deploymentFingerprint: z.string() }).passthrough(),
      })
      .passthrough(),
  })
  .passthrough()
const Status = z
  .object({
    data: z
      .object({
        state: z.string(),
        source: z.string().nullable().optional(),
        enrollmentId: z.string().nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough()

export type EngineEnrolment = { readonly enrollmentId: string }

function refusal(what: string, status: number): Error {
  return new Error(`${what} answered ${status}`)
}

export async function createEnrolmentLink(client: ConsoleClient, label: string): Promise<string> {
  const created = await client.call("POST", "/api/v1/enrollments", { tokenClass: "link", label })
  const parsed = Created.safeParse(created.body)
  if (created.status >= 300 || !parsed.success)
    throw refusal("creating an enrolment link on the console", created.status)
  return parsed.data.data.enrollmentLink
}

export async function consoleFingerprint(client: ConsoleClient): Promise<string> {
  const identity = await client.call("GET", "/api/v1/enrollment-deployment")
  const parsed = Deployment.safeParse(identity.body)
  if (identity.status >= 300 || !parsed.success)
    throw refusal("reading the console deployment identity", identity.status)
  return parsed.data.data.deploymentFingerprint
}

export async function enrolmentStatus(caller: EngineCaller): Promise<z.infer<typeof Status>["data"]> {
  const read = await engineCall(caller, "GET", ENROLMENT_PATH)
  const parsed = Status.safeParse(read.body)
  if (read.status !== 200 || !parsed.success) throw refusal("the engine enrolment status", read.status)
  return parsed.data.data
}

export async function enrolEngine(
  caller: EngineCaller,
  client: ConsoleClient,
  label: string,
): Promise<EngineEnrolment> {
  const expected = await consoleFingerprint(client)
  const link = await createEnrolmentLink(client, label)
  const started = await engineCall(caller, "POST", AUTHORIZATIONS_PATH, { link })
  const prepared = Prepared.safeParse(started.body)
  if (started.status !== 201 || !prepared.success) throw refusal("the engine enrolment authorisation", started.status)
  const offered = prepared.data.data.enrollment.deploymentFingerprint
  if (offered !== expected)
    throw new Error(
      `the engine was offered deployment fingerprint ${offered}, but the conformance console's is ${expected}, so it was not confirmed`,
    )
  const confirmed = await engineCall(
    caller,
    "POST",
    `${AUTHORIZATIONS_PATH}/${encodeURIComponent(prepared.data.data.flowId)}/completion`,
    { deploymentFingerprint: offered },
  )
  if (confirmed.status !== 200) throw refusal("confirming the engine enrolment", confirmed.status)
  const status = await enrolmentStatus(caller)
  if (status.state !== "enrolled" || typeof status.enrollmentId !== "string")
    throw new Error(`the engine enrolment ended ${status.state}, not enrolled`)
  return { enrollmentId: status.enrollmentId }
}
