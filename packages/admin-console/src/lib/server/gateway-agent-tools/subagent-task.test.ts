import { describe, expect, it } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { buildTaskToolDefinition } from "./task-tool-definition"
import { parseTaskToolArguments } from "./task-args"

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
