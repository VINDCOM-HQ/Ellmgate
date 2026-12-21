import { expect, it } from "bun:test"
import { zToolCallBlock } from "@ellmgate-ai/sdk/engine-zod"
import { modelChangesForBlock } from "./model-changes"

const base = {
  id: "bk_01jcz8k3m5n6p7q8r9s0t00001",
  sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
  messageId: "mg_01jcz8k3m5n6p7q8r9s0t00002",
  order: 0,
  type: "tool_call",
  callId: "edit-1",
  executor: "engine",
}
const timestamp = "2024-11-14T02:06:41.000Z"
const stats = { additions: 1, deletions: 1 }

function tool(toolName: string, metadata: object, executor = "engine") {
  return zToolCallBlock.parse({
    ...base, toolName, executor,
    progress: { status: "succeeded", input: {}, output: "Saved", title: "src/edit.ts", metadata, startedAt: timestamp, endedAt: timestamp },
  })
}

it("shows recorded text hunks for edits and writes, including line coordinates", () => {
  const patch = "--- old\n+++ new\n@@ -50,1 +50,1 @@\n-old\n+new\n"
  const path = "/work/src/edit.ts"
  const [edit] = modelChangesForBlock(tool("edit", { kind: "edit", filePath: path, diff: patch, diffStats: stats }))
  expect(edit).toEqual({
    summary: {
      sessionId: base.sessionId, messageId: base.messageId, blockId: base.id, fileIndex: 0,
      path, label: "src/edit.ts", change: "update", ...stats,
    },
    contents: { patch },
  })
  expect(modelChangesForBlock(tool("write", { kind: "write", filePath: path, diff: patch, diffStats: stats, existed: false }))[0].summary.change).toBe("add")
})

it("keeps the original file index, exact snapshots, and move targets in a multi-file patch", () => {
  const file = { filePath: "/work/file.ts", relativePath: "file.ts", change: "update", diff: "", before: "same\n",
    after: "same\n", diffStats: { additions: 0, deletions: 0 }, movePath: null }
  const changes = modelChangesForBlock(tool("apply_patch", { kind: "apply_patch", diff: "", files: [
    file,
    { ...file, relativePath: "moved.ts", change: "move", movePath: "/work/moved.ts" },
    { ...file, change: "delete", after: "", diffStats: { additions: 0, deletions: 1 } },
  ] }))
  expect(changes.map(({ summary }) => [summary.fileIndex, summary.change, summary.path])).toEqual([
    [1, "move", "/work/moved.ts"], [2, "delete", "/work/file.ts"],
  ])
  expect(changes[1].contents).toEqual({ before: "same\n", after: "" })
})

it("ignores uncompleted, mismatched, and gateway tool calls", () => {
  const metadata = { kind: "edit", filePath: "/work/src/edit.ts", diff: "+new", diffStats: stats }
  const succeeded = tool("edit", metadata)
  expect(modelChangesForBlock(tool("edit", metadata, "gateway"))).toEqual([])
  expect(modelChangesForBlock(tool("other", metadata))).toEqual([])
  expect(modelChangesForBlock(zToolCallBlock.parse({ ...succeeded, progress: { status: "queued", input: {}, rawInput: "{}" } }))).toEqual([])
})
