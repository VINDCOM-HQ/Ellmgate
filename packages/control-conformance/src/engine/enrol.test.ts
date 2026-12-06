import { afterEach, describe, expect, it } from "bun:test"
import { ConsoleClient } from "../stack/console-client"
import { enrolEngine, ENROLMENT_PATH } from "./enrol"

const FINGERPRINT = "0123456789abcdef0123456789abcdef"
const LINK = `ellmgate://enrol?console=x#token=egt_${"1".repeat(8)}-0000-4000-8000-${"2".repeat(12)}.${"s".repeat(43)}`
const servers: ReturnType<typeof Bun.serve>[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

function serve(handler: (request: Request, path: string) => Response | Promise<Response>): string {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => handler(request, new URL(request.url).pathname),
  })
  servers.push(server)
  return `http://127.0.0.1:${server.port}`
}

type Seen = { readonly method: string; readonly path: string; readonly body: string }

function fakeConsole(seen: Seen[]): string {
  return serve(async (request, path) => {
    seen.push({ method: request.method, path, body: await request.text() })
    if (path === "/api/v1/enrollment-deployment") return Response.json({ data: { deploymentFingerprint: FINGERPRINT } })
    if (path === "/api/v1/enrollments")
      return Response.json({ data: { enrollmentLink: LINK, token: "t" } }, { status: 201 })
    return Response.json({ error: { code: "not_found" } }, { status: 404 })
  })
}

function fakeEngine(seen: Seen[], offered: string): string {
  const state = { enrolled: false }
  return serve(async (request, path) => {
    seen.push({ method: request.method, path, body: await request.text() })
    if (path === `${ENROLMENT_PATH}/authorizations`)
      return Response.json(
        { data: { flowId: "flow-1", enrollment: { state: "pending", deploymentFingerprint: offered } } },
        { status: 201 },
      )
    if (path === `${ENROLMENT_PATH}/authorizations/flow-1/completion`) {
      state.enrolled = true
      return Response.json({ data: { state: "enrolled" } })
    }
    if (path === ENROLMENT_PATH)
      return Response.json({
        data: state.enrolled
          ? { state: "enrolled", source: "user", enrollmentId: "act-1" }
          : { state: "unenrolled", source: null, enrollmentId: null },
      })
    return Response.json({ error: { code: "not_found" } }, { status: 404 })
  })
}

function caller(url: string) {
  return { url, password: "engine-password", workspace: "workspace" }
}

describe("engine enrolment", () => {
  it("enrols with a console link after checking the deployment fingerprint the engine was offered", async () => {
    const consoleSeen: Seen[] = []
    const engineSeen: Seen[] = []
    const client = new ConsoleClient(fakeConsole(consoleSeen))
    const enrolment = await enrolEngine(
      caller(fakeEngine(engineSeen, FINGERPRINT)),
      client,
      "conformance engine community",
    )
    expect(enrolment).toEqual({ enrollmentId: "act-1" })
    expect(JSON.parse(consoleSeen.find((item) => item.path === "/api/v1/enrollments")?.body ?? "{}")).toEqual({
      tokenClass: "link",
      label: "conformance engine community",
    })
    expect(engineSeen.map((item) => `${item.method} ${item.path}`)).toEqual([
      `POST ${ENROLMENT_PATH}/authorizations`,
      `POST ${ENROLMENT_PATH}/authorizations/flow-1/completion`,
      `GET ${ENROLMENT_PATH}`,
    ])
    expect(JSON.parse(engineSeen[0]?.body ?? "{}")).toEqual({ link: LINK })
    expect(JSON.parse(engineSeen[1]?.body ?? "{}")).toEqual({ deploymentFingerprint: FINGERPRINT })
  })

  it("never confirms a deployment fingerprint that is not the conformance console's", async () => {
    const engineSeen: Seen[] = []
    const client = new ConsoleClient(fakeConsole([]))
    const offered = "f".repeat(32)
    await expect(enrolEngine(caller(fakeEngine(engineSeen, offered)), client, "label")).rejects.toThrow(
      "so it was not confirmed",
    )
    expect(engineSeen.some((item) => item.path.endsWith("/completion"))).toBe(false)
  })

  it("keeps the enrolment link out of its errors", async () => {
    const client = new ConsoleClient(fakeConsole([]))
    const refusing = serve(() => Response.json({ error: { code: "invalid_link" } }, { status: 400 }))
    const failure = await enrolEngine(caller(refusing), client, "label").catch((error: unknown) => error)
    expect(failure instanceof Error ? failure.message : "").toBe("the engine enrolment authorisation answered 400")
  })
})
