import { describe, expect, test } from "bun:test"
import type { ExecutionStatus, MessageBlock, PolicyHold, SessionMessage } from "@ellmgate-ai/sdk"
import { zAgentSession, zMessageBlock } from "@ellmgate-ai/sdk/engine-zod"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { PolicyRefusalClasses } from "@vindcom/platform-core/schemas/policy-refusal-classes"
import { dict as en } from "@/i18n/en"
import {
  POLICY_ACTION_KEYS,
  POLICY_CONTINUE_PROMPT,
  POLICY_RETRY_PROMPT,
  actionKey,
  approvalScopeKey,
  elevatedBanner,
  engineRefusesElevated,
  pendingHold,
  policyChoicePrompt,
  retryOffered,
  turnPolicyStop,
} from "./policy-outcome"

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../../../sdk/contract/v1/fixtures/${name}.json`, import.meta.url)),
      "utf8",
    ),
  )

const TURN = "mg_01jcz8k3m5n6p7q8r9s0t00001"
const REPLY = "mg_01jcz8k3m5n6p7q8r9s0t00002"

const prompt: SessionMessage = {
  id: TURN,
  sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
  role: "user",
  order: 1,
  createdAt: "2024-11-14T02:06:40.000Z",
  agent: "build",
  model: { providerId: "gateway", modelId: "sonnet" },
}

const reply = (finishReason?: "stop" | "policy_blocked" | "policy_block_limit"): SessionMessage => ({
  id: REPLY,
  sessionId: prompt.sessionId,
  role: "assistant",
  order: 2,
  createdAt: "2024-11-14T02:06:41.000Z",
  parentId: TURN,
  providerId: "gateway",
  modelId: "sonnet",
  mode: "build",
  agent: "build",
  workingDirectory: { cwd: "/w", root: "/w" },
  cost: 0,
  usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  finishReason,
})

const organisationBlock = (): MessageBlock => zMessageBlock.parse(fixture("MessageBlock.toolCall-organisation-class"))

describe("actionKey", () => {
  test("names every refusal class with its own plain-language key", () => {
    const classes = Object.keys(POLICY_ACTION_KEYS)
    expect(classes).toHaveLength(21)
    expect(new Set(Object.values(POLICY_ACTION_KEYS)).size).toBe(21)
    expect(actionKey("file_delete")).toBe("policy.action.file_delete")
  })

  test("falls back to a generic action for a missing or unknown class", () => {
    expect(actionKey(undefined)).toBe("policy.action.unknown")
    expect(actionKey("something_new")).toBe("policy.action.unknown")
  })
})

describe("turnPolicyStop", () => {
  test("reports nothing for a turn that finished normally", () => {
    expect(turnPolicyStop({ turnId: TURN, messages: [prompt, reply("stop")], blocksOf: () => [] })).toBeUndefined()
  })

  test("reports the blocked action class from the reply's organisation refusal", () => {
    const block = organisationBlock()
    const stop = turnPolicyStop({
      turnId: TURN,
      messages: [prompt, reply("policy_blocked")],
      blocksOf: (id) => (id === REPLY ? [block] : []),
    })
    expect(stop).toEqual({ reason: "policy_blocked", action: "file_delete" })
  })

  test("still reports a stop at the block limit when no class is known", () => {
    expect(
      turnPolicyStop({ turnId: TURN, messages: [prompt, reply("policy_block_limit")], blocksOf: () => [] }),
    ).toEqual({ reason: "policy_block_limit", action: undefined })
  })

  test("ignores replies that belong to another turn", () => {
    expect(
      turnPolicyStop({ turnId: "mg_other", messages: [prompt, reply("policy_blocked")], blocksOf: () => [] }),
    ).toBeUndefined()
  })
})

describe("pendingHold", () => {
  const hold = (reason: PolicyHold["reason"], acknowledgementRequired: boolean): PolicyHold => ({
    class: "file_delete",
    heldAt: "2024-11-14T02:07:40.000Z",
    reason,
    acknowledgementRequired,
  })

  test("needs acknowledging only for the per-session limit", () => {
    expect(pendingHold(hold("session_limit", true), false)).toEqual({ action: "file_delete" })
    expect(pendingHold(hold("policy_blocked", false), false)).toBeUndefined()
    expect(pendingHold(undefined, false)).toBeUndefined()
  })

  test("reads the recorded session on hold", () => {
    const session = zAgentSession.parse(fixture("AgentSession.policy-hold"))
    expect(pendingHold(session.policyHold, false)).toEqual({ action: "file_delete" })
  })

  test("holds a session the engine refused with policy_hold even before its hold is known", () => {
    expect(pendingHold(undefined, true)).toEqual({ action: undefined })
  })
})

describe("approvalScopeKey", () => {
  test("words a shell approval as this exact command and anything else as this exact request", () => {
    expect(approvalScopeKey("bash")).toBe("approvals.session.scope.command")
    expect(approvalScopeKey("edit")).toBe("approvals.session.scope.action")
  })
})

describe("policy choices", () => {
  test("send the same fixed prompts as the WebUI", () => {
    expect(POLICY_RETRY_PROMPT).toBe("Try that again.")
    expect(POLICY_CONTINUE_PROMPT).toBe("Continue without that action.")
    expect(policyChoicePrompt("retry")).toBe("Try that again.")
    expect(policyChoicePrompt("continue")).toBe("Continue without that action.")
  })
})

const execution = (elevated: boolean, effective: ExecutionStatus["effective"]): ExecutionStatus => ({
  elevated,
  kinds: elevated ? ["administrators", "full_token"] : [],
  effective,
})

describe("engineRefusesElevated", () => {
  test("is true only while an elevated engine is refused, or before its status is known", () => {
    expect(engineRefusesElevated(execution(true, "refuse"))).toBe(true)
    expect(engineRefusesElevated(undefined)).toBe(true)
    expect(engineRefusesElevated(execution(true, "approve"))).toBe(false)
    expect(engineRefusesElevated(execution(true, "allow"))).toBe(false)
    expect(engineRefusesElevated(execution(false, "refuse"))).toBe(false)
  })
})

describe("retryOffered", () => {
  test("withholds Retry for an elevated block the engine would refuse again", () => {
    expect(retryOffered("elevated_execution", execution(true, "refuse"))).toBe(false)
    expect(retryOffered("elevated_execution", undefined)).toBe(false)
  })

  test("offers Retry once the engine no longer refuses, and for every other class", () => {
    expect(retryOffered("elevated_execution", execution(false, "refuse"))).toBe(true)
    expect(retryOffered("elevated_execution", execution(true, "approve"))).toBe(true)
    expect(retryOffered("file_delete", execution(true, "refuse"))).toBe(true)
    expect(retryOffered(undefined, undefined)).toBe(true)
  })
})

describe("elevatedBanner", () => {
  test("shows nothing while the engine is not elevated or its status is unknown", () => {
    expect(elevatedBanner(undefined)).toBeUndefined()
    expect(elevatedBanner(execution(false, "allow"))).toBeUndefined()
  })

  test("states what the organisation allows for an elevated engine", () => {
    expect(elevatedBanner(execution(true, "refuse"))).toEqual({ tone: "warning", body: "policy.elevated.refuse" })
    expect(elevatedBanner(execution(true, "approve"))).toEqual({ tone: "info", body: "policy.elevated.approve" })
    expect(elevatedBanner(execution(true, "allow"))).toEqual({ tone: "info", body: "policy.elevated.allow" })
  })

  test("words each mode as the other apps do", () => {
    expect(en["policy.elevated.title"]).toBe("Running with administrator rights")
    expect(en["policy.elevated.refuse"]).toBe(
      "Ellmgate is running with administrator rights, so your organisation has turned off commands and local files. Close Ellmgate and start it as a normal user. If this machine must run elevated, ask your administrator to allow it for this device.",
    )
    expect(en["policy.elevated.approve"]).toBe(
      "Ellmgate is running with administrator rights. Your organisation allows commands and local files with approval, so every tool call asks you first.",
    )
    expect(en["policy.elevated.allow"]).toBe(
      "Ellmgate is running with administrator rights. Your organisation allows commands and local files to run with those rights.",
    )
  })
})

describe("English action labels", () => {
  test("use the shared label of every refusal class", () => {
    for (const entry of PolicyRefusalClasses.CLASSES) {
      const key = actionKey(entry.id)
      expect(key).not.toBe("policy.action.unknown")
      expect(en[key]).toBe(entry.label)
    }
  })
})
