import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import type { ZodType } from "zod"
import * as validators from "./engine-zod.js"
import { loadRecordedExchanges, loadRouteCatalog } from "./testing/index.js"

const PACKAGE_JSON = path.resolve(import.meta.dir, "..", "package.json")
const STREAMED = new Set(["streamAllEvents", "streamWorkspaceEvents", "attachTerminal"])

function responseValidator(operationId: string): ZodType | undefined {
  const name = `z${operationId.charAt(0).toUpperCase()}${operationId.slice(1)}Response`
  return new Map<string, ZodType>(Object.entries(validators)).get(name)
}

describe("generated engine validators", () => {
  it("are published as the sdk engine-zod entry", () => {
    const manifest: { exports: Record<string, string> } = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"))
    expect(manifest.exports["./engine-zod"]).toBe("./src/engine-zod.ts")
  })

  it("exist for every catalogued operation that answers with a body", () => {
    const exchanges = loadRecordedExchanges()
    const withBody = new Set(
      exchanges
        .filter((exchange) => exchange.response.status < 300 && exchange.response.body !== undefined)
        .map((exchange) => exchange.operationId),
    )
    const catalogued = new Set(loadRouteCatalog().map((route) => route.operationId))
    const missing = [...withBody].filter(
      (operationId) => catalogued.has(operationId) && !responseValidator(operationId),
    )
    expect(missing).toEqual([])
  })

  it("accept every recorded success reply", () => {
    const failures = loadRecordedExchanges()
      .filter((exchange) => exchange.response.status < 300 && exchange.response.body !== undefined)
      .filter((exchange) => !STREAMED.has(exchange.operationId))
      .filter((exchange) => responseValidator(exchange.operationId)?.safeParse(exchange.response.body).success !== true)
      .map((exchange) => exchange.name)
    expect(failures).toEqual([])
  })

  it("type every engine event frame", () => {
    const frame = {
      event: "session.turn.finished",
      workspace: "/home/dev/projects/atlas",
      data: { sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001" },
    }
    expect(validators.zEventFrame.safeParse(frame).success).toBe(true)
    expect(validators.zEventFrame.safeParse({ ...frame, event: "session.unknown" }).success).toBe(false)
  })

  it("keep the sub-agent labels on questions and approvals", () => {
    const labels = { rootSessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001", agent: "explore" }
    const question = {
      id: "qn_01jcz8k3m5n6p7q8r9s0t00002",
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002",
      ...labels,
      items: [{ text: "Which folder?", heading: "Folder", choices: [] }],
    }
    const approval = {
      id: "ap_01jcz8k3m5n6p7q8r9s0t00002",
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002",
      ...labels,
      permission: "bash",
      patterns: ["git log"],
      metadata: { mcp: false, severity: "normal", sessionApproval: false },
      alwaysPatterns: [],
    }
    expect(validators.zQuestionPrompt.parse(question)).toMatchObject(labels)
    expect(validators.zApprovalRequest.parse(approval)).toMatchObject(labels)
    expect(validators.zQuestionPrompt.safeParse({ ...question, agent: "" }).success).toBe(false)
    expect(validators.zApprovalRequest.safeParse({ ...approval, rootSessionId: "root" }).success).toBe(false)
  })

  it("keep the harness check and improvement probe labels on questions and approvals", () => {
    const approval = {
      id: "ap_01jcz8k3m5n6p7q8r9s0t00003",
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
      harnessCheck: { script: "run-tests", event: "before_finish" as const },
      permission: "bash",
      patterns: ["sh run-tests.sh"],
      metadata: { mcp: false, severity: "normal", sessionApproval: true },
      alwaysPatterns: ["sh run-tests.sh"],
    }
    const question = {
      id: "qn_01jcz8k3m5n6p7q8r9s0t00003",
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002",
      rootSessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
      agent: "code-review",
      probe: { loopId: "lp_0123456789abcdef0123", index: 1 },
      harnessCheckSubAgent: { persona: "code-review", event: "file_changed" as const },
      items: [{ text: "Cover generated files?", heading: "Scope", choices: [] }],
    }
    expect(validators.zApprovalRequest.parse(approval).harnessCheck).toEqual(approval.harnessCheck)
    expect(validators.zQuestionPrompt.parse(question)).toMatchObject({
      probe: question.probe,
      harnessCheckSubAgent: question.harnessCheckSubAgent,
    })
    const unknownEvent = { ...approval, harnessCheck: { script: "run-tests", event: "on_save" } }
    expect(validators.zApprovalRequest.safeParse(unknownEvent).success).toBe(false)
    const blankScript = { ...approval, harnessCheck: { script: "", event: "before_finish" } }
    expect(validators.zApprovalRequest.safeParse(blankScript).success).toBe(false)
    const extra = { ...question, harnessCheckSubAgent: { persona: "code-review", event: "file_changed", prompt: "x" } }
    expect(validators.zQuestionPrompt.parse(extra).harnessCheckSubAgent).toEqual(question.harnessCheckSubAgent)
  })

  it("type the sub-agent tree with closed statuses and cost", () => {
    const run = {
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002",
      parentId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
      agent: "general",
      title: "Fix the parser (@general subagent)",
      status: "waiting",
      scope: ["src/parser/**"],
      createdAt: "2026-12-18T01:30:00.000Z",
      usage: {
        own: {
          costUsd: 0.01,
          tokens: { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
        subtree: {
          costUsd: 0.02,
          tokens: { inputTokens: 2, outputTokens: 2, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        },
        byPersona: [],
      },
    }
    expect(validators.zListSubAgentsResponse.parse({ data: [run] }).data[0]?.status).toBe("waiting")
    for (const status of ["queued", "running", "waiting", "finished", "failed", "stopped"]) {
      expect(validators.zSubAgentRun.safeParse({ ...run, status }).success).toBe(true)
    }
    expect(validators.zSubAgentRun.safeParse({ ...run, status: "paused" }).success).toBe(false)
    expect(validators.zSubAgentRun.safeParse({ ...run, parentId: "root" }).success).toBe(false)
    const negative = { ...run, usage: { ...run.usage, own: { ...run.usage.own, costUsd: -1 } } }
    expect(validators.zSubAgentRun.safeParse(negative).success).toBe(false)
  })

  it("type the public harness trigger result without script content", () => {
    const frame = {
      event: "harness.trigger.ran",
      workspace: "/home/dev/projects/atlas",
      data: {
        resultId: "tr_01jcz8k3m5n6p7q8r9s0t00104",
        sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
        event: "check_failed",
        action: "run_script",
        name: "run-tests",
        outcome: "failed",
        exitCode: 1,
      },
    }
    expect(validators.zEventFrame.safeParse(frame).success).toBe(true)
    const withOutput = { ...frame, data: { ...frame.data, output: "secret" } }
    expect(validators.zEventFrame.parse(withOutput).data).toEqual(frame.data)
    const unknownOutcome = { ...frame, data: { ...frame.data, outcome: "exploded" } }
    expect(validators.zEventFrame.safeParse(unknownOutcome).success).toBe(false)
    const { resultId: _resultId, ...unkeyed } = frame.data
    expect(validators.zEventFrame.safeParse({ ...frame, data: unkeyed }).success).toBe(false)
    const wrongKind = { ...frame, data: { ...frame.data, resultId: "sn_01jcz8k3m5n6p7q8r9s0t00001" } }
    expect(validators.zEventFrame.safeParse(wrongKind).success).toBe(false)
  })

  it("type the listed trigger results with their time and message, never script content", () => {
    const result = {
      resultId: "tr_01jcz8k3m5n6p7q8r9s0t00104",
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002",
      rootSessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
      event: "before_finish" as const,
      action: "run_script" as const,
      name: "run-tests",
      outcome: "failed" as const,
      exitCode: 1,
      createdAt: "2026-12-18T01:30:00.000Z",
      messageId: "mg_01jcz8k3m5n6p7q8r9s0t00011",
    }
    expect(validators.zListTriggerResultsResponse.parse({ data: [result] }).data).toEqual([result])
    const withOutput = { ...result, output: "secret" }
    expect(validators.zTriggerResult.parse(withOutput)).toEqual(result)
    expect(validators.zTriggerResult.safeParse({ ...result, createdAt: 1797557400000 }).success).toBe(false)
    expect(validators.zTriggerResult.safeParse({ ...result, createdAt: "yesterday" }).success).toBe(false)
    const { createdAt: _createdAt, ...untimed } = result
    expect(validators.zTriggerResult.safeParse(untimed).success).toBe(false)
    const { resultId: _resultId, ...unkeyed } = result
    expect(validators.zTriggerResult.safeParse(unkeyed).success).toBe(false)
  })

  it("type whether an agent offers the improvement loop", () => {
    const agent = { name: "build", mode: "primary", toolRules: [], improvementOffered: true }
    expect(validators.zAgentProfile.parse(agent).improvementOffered).toBe(true)
    expect(validators.zAgentProfile.safeParse({ ...agent, improvementOffered: "yes" }).success).toBe(false)
  })
})
