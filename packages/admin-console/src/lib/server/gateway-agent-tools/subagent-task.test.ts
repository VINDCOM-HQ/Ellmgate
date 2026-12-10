import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { buildTaskToolDefinition } from "./task-tool-definition"
import { parseTaskToolArguments } from "./task-args"
import { resolveSubagentTaskPlan, type SubagentTaskStore } from "./subagent-task"

function issueText(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiError) return `${error.status} ${error.code ?? ""} ${JSON.stringify(error.details ?? {})}`
    throw error
  }
  return "did not throw"
}

describe("buildTaskToolDefinition", () => {
  it("lists subagent names in parameters enum", () => {
    const tool = buildTaskToolDefinition([
      { name: "explore", description: "Research agent" },
      { name: "code-review", description: null },
    ])
    expect(tool.name).toBe("task")
    const props = tool.parameters.properties as Record<string, { enum?: string[] }>
    expect(props.subagent_type.enum).toEqual(["explore", "code-review"])
    expect(tool.description).toContain("explore")
    expect(tool.parameters.required).toEqual(["description", "subagent_type"])
  })
})

describe("parseTaskToolArguments", () => {
  it("defaults prompt to description when omitted", () => {
    const args = parseTaskToolArguments(
      JSON.stringify({
        description: "Write unit tests",
        subagent_type: "test-writer",
      }),
    )
    expect(args.prompt).toBe("Write unit tests")
  })

  it("throws ApiError for invalid JSON", () => {
    expect(issueText(() => parseTaskToolArguments("not-json"))).toMatch("Task arguments must be valid JSON")
  })
})

const TENANT = "a1000000-0000-4000-8000-000000000001"
const ROLE = "e1000000-0000-4000-8000-000000000001"

type StoreRows = {
  caller?: { permission: Record<string, string | Record<string, string>> | null; mode: string | null } | null
  subagent?: { prompt: string; mode: string | null } | null
  model?: { allowedRoleIds: string[] } | null
}

function storeOf(rows: StoreRows, lookups: string[] = []): SubagentTaskStore {
  return {
    callerPersona: async (tenantId, name) => {
      lookups.push(`caller:${tenantId}:${name}`)
      return rows.caller === undefined ? { permission: { task: "allow" }, mode: "primary" } : rows.caller
    },
    enabledSubagent: async (tenantId, name) => {
      lookups.push(`subagent:${tenantId}:${name}`)
      return rows.subagent === undefined ? { prompt: "You explore.", mode: "subagent" } : rows.subagent
    },
    enabledModel: async (tenantId, providerId, modelId) => {
      lookups.push(`model:${tenantId}:${providerId}/${modelId}`)
      return rows.model === undefined ? { allowedRoleIds: [] } : rows.model
    },
  }
}

const SCOPE = { tenantId: TENANT, roleIds: [ROLE], callerPersonaName: "build", providerId: "openai", modelId: "gpt-5" }
const ARGS = JSON.stringify({ description: "Look", prompt: "Look around", subagent_type: "explore" })

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    if (error instanceof ApiError) return `${error.status} ${error.code ?? ""}`
    throw error
  }
  return "did not throw"
}

describe("resolveSubagentTaskPlan", () => {
  it("returns the sub-agent prompt and the task content, looked up in the caller's tenant", async () => {
    const lookups: string[] = []
    const plan = await resolveSubagentTaskPlan(SCOPE, ARGS, storeOf({}, lookups))
    expect(plan).toEqual({
      subagentType: "explore",
      systemPrompt: "You explore.",
      userContent: "[Task: Look]\n\nLook around",
    })
    expect(lookups).toEqual([`caller:${TENANT}:build`, `subagent:${TENANT}:explore`, `model:${TENANT}:openai/gpt-5`])
  })

  it("refuses a caller persona that does not exist", async () => {
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, storeOf({ caller: null })))).toBe("403 forbidden")
  })

  it("refuses a sub-agent delegating to another sub-agent", async () => {
    const store = storeOf({ caller: { permission: { task: "allow" }, mode: "subagent" } })
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, store))).toBe("403 forbidden")
  })

  it("refuses a delegation the caller persona does not permit", async () => {
    const store = storeOf({ caller: { permission: { task: { "*": "deny" } }, mode: "primary" } })
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, store))).toBe("403 forbidden")
  })

  it("refuses an unknown, disabled or primary-only sub-agent", async () => {
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, storeOf({ subagent: null })))).toBe(
      "404 not_found",
    )
    const primary = storeOf({ subagent: { prompt: "p", mode: "primary" } })
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, primary))).toBe("404 not_found")
  })

  it("refuses a model that is disabled or not open to the caller's roles", async () => {
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, storeOf({ model: null })))).toBe("403 forbidden")
    const otherRole = storeOf({ model: { allowedRoleIds: ["f1000000-0000-4000-8000-000000000001"] } })
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, ARGS, otherRole))).toBe("403 forbidden")
    const ownRole = storeOf({ model: { allowedRoleIds: [ROLE] } })
    expect((await resolveSubagentTaskPlan(SCOPE, ARGS, ownRole)).subagentType).toBe("explore")
  })

  it("rejects malformed task arguments before any lookup", async () => {
    const lookups: string[] = []
    expect(await refusal(() => resolveSubagentTaskPlan(SCOPE, "not-json", storeOf({}, lookups)))).toBe(
      "400 invalid_request",
    )
    expect(lookups).toEqual([])
  })
})
