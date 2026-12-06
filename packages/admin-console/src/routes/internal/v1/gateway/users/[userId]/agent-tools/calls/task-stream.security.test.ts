import { beforeEach, describe, expect, it, mock } from "bun:test"
import { createSseParser } from "@ellmgate-ai/util/sse"
import { ApiError } from "#lib/server/api-utils.ts"

const HOME_TENANT = "a1000000-0000-4000-8000-000000000001"
const CALLER_USER = "d1000000-0000-4000-8000-000000000001"

let serviceAuthorised = true
let toolOffered = true
let personaTenants: string[] = []
let taskRuns = 0

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (!serviceAuthorised || request.headers.get("authorization") !== "Bearer service") {
      throw new ApiError(401, "unauthorized")
    }
  },
}))
mock.module("#lib/server/gateway-tenant.ts", () => ({ gatewayDeploymentTenantId: async () => HOME_TENANT }))
mock.module("#lib/server/gateway-user.ts", () => ({
  resolveGatewayUserId: async () => ({ id: CALLER_USER }),
  resolveDbUserIdForTenant: async () => CALLER_USER,
}))
const actualRoles = await import("#lib/server/gateway-roles.ts")
mock.module("#lib/server/gateway-roles.ts", () => ({
  ...actualRoles,
  parseGroupsHeader: () => [],
  parseActingRoleIdsHeader: () => [],
  parsePrincipalHeader: () => null,
  resolveEffectiveRoleIds: async () => [],
}))
const actualDepartments = await import("#lib/server/department-utils.ts")
mock.module("#lib/server/department-utils.ts", () => ({
  ...actualDepartments,
  resolvePrimaryDepartmentAt: async () => null,
}))
const actualCallerPolicy = await import("#lib/server/gateway-agent-tools/caller-policy.ts")
mock.module("#lib/server/gateway-agent-tools/caller-policy.ts", () => ({
  ...actualCallerPolicy,
  resolveCallerPersona: async (tenantId: string) => {
    personaTenants.push(tenantId)
    return { kind: "persona", name: "build", permission: {} }
  },
  loadGatewayToolRules: async () => [],
}))
const actualResolve = await import("#lib/server/gateway-agent-tools/resolve.ts")
mock.module("#lib/server/gateway-agent-tools/resolve.ts", () => ({
  ...actualResolve,
  gatewayToolOffered: () => toolOffered,
}))
const actualExecute = await import("#lib/server/gateway-agent-tools/execute.ts")
mock.module("#lib/server/gateway-agent-tools/execute.ts", () => ({
  ...actualExecute,
  executeGatewayAgentTool: async () => "plain output",
}))
const actualSubagent = await import("#lib/server/gateway-agent-tools/subagent-task.ts")
mock.module("#lib/server/gateway-agent-tools/subagent-task.ts", () => ({
  ...actualSubagent,
  executeSubagentTaskStreaming: async (_ctx: unknown, _args: string, onDelta: (chunk: string) => void) => {
    taskRuns += 1
    onDelta("partial ")
    return "partial result"
  },
}))

const call = await import("./+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

const PATH = "/internal/v1/gateway/users/u/agent-tools/calls"

function callTask(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return call.POST({
    request: new Request(`http://localhost${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer service", ...headers },
      body: JSON.stringify(body),
    }),
    params: { userId: "u" },
  } as never)
}

const STREAM = { accept: "text/event-stream" }

describe("the sub-agent task stream is chosen by Accept", () => {
  beforeEach(() => {
    serviceAuthorised = true
    toolOffered = true
    personaTenants = []
    taskRuns = 0
  })

  it("returns 401 without the gateway service token", async () => {
    serviceAuthorised = false
    const response = await callTask({ tool: "task", arguments: "{}" }, STREAM)
    expect(response.status).toBe(401)
    expect(taskRuns).toBe(0)
  })

  it("returns 403 when the persona may not run the task tool", async () => {
    toolOffered = false
    const response = await callTask({ tool: "task", arguments: "{}" }, STREAM)
    expect(response.status).toBe(403)
    expect(taskRuns).toBe(0)
  })

  it("CSRF: only the service bearer authorises; a cookie session never starts a stream", async () => {
    expect(requiresCsrfCheck(PATH, "POST")).toBe(true)
    const response = await call.POST({
      request: new Request(`http://localhost${PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: "session=s", "x-csrf-token": "t", ...STREAM },
        body: JSON.stringify({ tool: "task", arguments: "{}" }),
      }),
      params: { userId: "u" },
    } as never)
    expect(response.status).toBe(401)
    expect(taskRuns).toBe(0)
  })

  it("IDOR: the persona always resolves in the deployment tenant, whatever the body names", async () => {
    await callTask({ tool: "task", arguments: "{}", personaName: "outsider" }, STREAM)
    expect(personaTenants).toEqual([HOME_TENANT])
    const smuggled = await callTask(
      { tool: "task", arguments: "{}", personaName: "outsider", tenantId: "f0000000" },
      STREAM,
    )
    expect(smuggled.status).toBe(400)
    expect(personaTenants).toEqual([HOME_TENANT])
  })

  it("validates the body and refuses a missing tool", async () => {
    expect((await callTask({ tool: "" }, STREAM)).status).toBe(400)
    expect((await callTask({ tool: "task", arguments: "x".repeat(100_001) }, STREAM)).status).toBe(400)
    expect(taskRuns).toBe(0)
  })

  it("streams numbered task events when Accept asks for an event stream", async () => {
    const response = await callTask({ tool: "task", arguments: "{}" }, STREAM)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/event-stream")
    const parser = createSseParser()
    const messages = [...parser.push(await response.text()), ...parser.finish()]
    expect(messages.map((message) => [message.id, message.event])).toEqual([
      ["1", "task.output.appended"],
      ["2", "task.finished"],
    ])
    expect(taskRuns).toBe(1)
  })

  it("a body flag never selects streaming; without Accept the call answers JSON", async () => {
    const response = await callTask({ tool: "task", arguments: "{}", stream: true })
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(await response.json()).toEqual({ data: { output: "plain output" } })
    expect(taskRuns).toBe(0)
  })
})
