import { describe, expect, it } from "bun:test"
import type { ToolMetadata } from "@ellmgate-ai/sdk"
import { metadataOf } from "./tool-metadata"

const shell: ToolMetadata = { kind: "shell", output: "ok", exitCode: 0, description: "list", cwd: "/w" }
const task: ToolMetadata = { kind: "task", sessionId: "sn_child", model: { providerId: "p", modelId: "m" } }

describe("metadataOf", () => {
  it("returns the metadata when its kind matches", () => {
    expect(metadataOf(shell, "shell")?.output).toBe("ok")
    expect(metadataOf(task, "task")?.sessionId).toBe("sn_child")
  })

  it("returns undefined for another kind or no metadata", () => {
    expect(metadataOf(shell, "task")).toBeUndefined()
    expect(metadataOf(undefined, "shell")).toBeUndefined()
  })
})
