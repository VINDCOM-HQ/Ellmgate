import { expect, test } from "bun:test"
import { timestampOf, type ToolCallBlock, type ToolMetadata } from "@ellmgate-ai/sdk"
import { appliedEdits, groupAppliedEdits } from "./session-changes-model"

const counts = { additions: 1, deletions: 1 }
const stamp = timestampOf(1)
const call = (metadata: ToolMetadata, id = "block-one"): ToolCallBlock => ({
  id,
  sessionId: "session-one",
  messageId: "message-one",
  order: 0,
  type: "tool_call",
  callId: id,
  toolName: metadata.kind,
  executor: "engine",
  progress: { status: "succeeded", input: {}, output: "", title: "", metadata, startedAt: stamp, endedAt: stamp },
})
const edit = (filePath = "C:/Work/Project/src/file.ts") => call({ kind: "edit", filePath, diff: "patch", diffStats: counts })

test("only shows completed engine edits for the active session", () => {
  const block = edit()
  expect(appliedEdits(block, "another-session")).toEqual([])
  expect(appliedEdits({ ...block, executor: "gateway" }, "session-one")).toEqual([])
  expect(appliedEdits({ ...block, toolName: "read" }, "session-one")).toEqual([])
  expect(appliedEdits({ ...block, progress: { status: "running", input: {}, startedAt: stamp } }, "session-one")).toEqual([])
  expect(appliedEdits(block, "session-one")).toEqual([{ id: block.id, path: "C:/Work/Project/src/file.ts", diff: "patch", counts }])
})

test("folds Windows aliases into one file with separate recorded edits", () => {
  const edits = [
    ...appliedEdits(edit(), "session-one"),
    ...appliedEdits(edit("c:\\work\\project\\src\\File.ts"), "session-one"),
    ...appliedEdits(edit("C:/Work/Project-two/src/file.ts"), "session-one"),
  ]
  const files = groupAppliedEdits(edits, "C:\\Work\\Project")
  expect(files.size).toBe(2)
  expect(files.get("c:/work/project/src/file.ts")).toMatchObject({
    path: "src/file.ts",
    counts: { additions: 2, deletions: 2 },
    edits: edits.slice(0, 2),
  })
  expect(files.get("c:/work/project-two/src/file.ts")?.path).toBe("C:/Work/Project-two/src/file.ts")
})

test("keeps deleted text and displays a moved patch under its destination", () => {
  const block = call({
    kind: "apply_patch",
    diff: "",
    files: [
      { filePath: "/p/deleted.ts", relativePath: "deleted.ts", movePath: null, change: "delete", diff: "", before: "old", after: "", diffStats: { additions: 0, deletions: 1 } },
      { filePath: "/p/original.ts", relativePath: "moved.ts", movePath: "/p/moved.ts", change: "move", diff: "", before: "before", after: "after", diffStats: counts },
    ],
  })
  expect(appliedEdits(block, "session-one")).toMatchObject([
    { id: "block-one:0", path: "/p/deleted.ts", contents: { before: "old", after: "" } },
    { id: "block-one:1", path: "/p/moved.ts", contents: { before: "before", after: "after" } },
  ])
})
