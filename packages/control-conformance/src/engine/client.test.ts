import { describe, expect, it } from "bun:test"
import { absorb, emptyCollected, openWork, replyOf, runEngineTurn } from "./client"

const caller = { url: "http://127.0.0.1:1", password: "unused", workspace: "unused" }

function opened(id: string, parentId: string | null) {
  return { event: "session.opened", data: { session: { id, parentId } } }
}

function toolBlock(sessionId: string, callId: string, status: string) {
  return {
    event: "message.block.changed",
    data: {
      block: { id: `b_${callId}`, sessionId, type: "tool_call", toolName: "bash", callId, progress: { status } },
    },
  }
}

function textBlock(sessionId: string, id: string, text: string, messageId = `m_${id}`) {
  return { event: "message.block.changed", data: { block: { id, sessionId, messageId, type: "text", text } } }
}

function message(sessionId: string, id: string, role: string) {
  return { event: "message.changed", data: { message: { id, sessionId, role } } }
}

describe("absorb", () => {
  it("follows tools run by sub-agent sessions of the turn, however deep", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", opened("ses_child", "ses_root"), collected)
    await absorb(caller, "ses_root", opened("ses_grandchild", "ses_child"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_child", "call_1", "succeeded"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_grandchild", "call_2", "failed"), collected)
    expect([...collected.tools.values()]).toEqual([
      { name: "bash", succeeded: true, failure: null },
      { name: "bash", succeeded: false, failure: "error" },
    ])
  })

  it("ignores sessions that are not part of the turn", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", opened("ses_other", "ses_elsewhere"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_other", "call_1", "succeeded"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_unknown", "call_2", "succeeded"), collected)
    expect(collected.tools.size).toBe(0)
  })

  it("takes the reply only from the root session", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", opened("ses_child", "ses_root"), collected)
    await absorb(caller, "ses_root", message("ses_child", "m_t1", "assistant"), collected)
    await absorb(caller, "ses_root", textBlock("ses_child", "t1", "sub-agent notes"), collected)
    await absorb(caller, "ses_root", message("ses_root", "m_t2", "assistant"), collected)
    await absorb(caller, "ses_root", textBlock("ses_root", "t2", "final answer"), collected)
    expect(replyOf(collected)).toBe("final answer")
  })

  it("takes only assistant text as the reply, never the user's own prompt", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", message("ses_root", "m_user", "user"), collected)
    await absorb(caller, "ses_root", textBlock("ses_root", "t_user", "Reply with ready (marker).", "m_user"), collected)
    await absorb(caller, "ses_root", textBlock("ses_root", "t_reply", "ready", "m_reply"), collected)
    await absorb(caller, "ses_root", message("ses_root", "m_reply", "assistant"), collected)
    expect(replyOf(collected)).toBe("ready")
  })

  it("leaves out text whose message never said it came from the assistant", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", textBlock("ses_root", "t_unknown", "unattributed"), collected)
    expect(replyOf(collected)).toBe("")
  })

  it("ends the turn only when the root session finishes", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", opened("ses_child", "ses_root"), collected)
    await absorb(caller, "ses_root", { event: "session.turn.finished", data: { sessionId: "ses_child" } }, collected)
    expect(collected.done).toBe(false)
    await absorb(caller, "ses_root", { event: "session.turn.finished", data: { sessionId: "ses_root" } }, collected)
    expect(collected.done).toBe(true)
  })
})

describe("an engine that refuses its own event stream", () => {
  it("reports the refusal as the turn's outcome instead of failing the case", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ error: { code: "session_expired", message: "signed out" } }, { status: 401 }),
    })
    try {
      const result = await runEngineTurn(
        { url: `http://127.0.0.1:${server.port}`, password: "p", workspace: "w" },
        { text: "hi", model: { providerId: "p", modelId: "m" }, agent: null },
      )
      expect(result.status).toBe(401)
      expect(result.errorCode).toBe("session_expired")
    } finally {
      server.stop(true)
    }
  })

  it("still fails the case when the event stream breaks for any other reason", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("", { status: 500 }) })
    try {
      await expect(
        runEngineTurn(
          { url: `http://127.0.0.1:${server.port}`, password: "p", workspace: "w" },
          { text: "hi", model: { providerId: "p", modelId: "m" }, agent: null },
        ),
      ).rejects.toThrow("the engine event stream answered 500")
    } finally {
      server.stop(true)
    }
  })
})

function approvalFrame(id: string, sessionApproval: boolean, alwaysPatterns: readonly string[]) {
  return {
    event: "approval.requested",
    data: { approval: { id, sessionId: "ses_root", alwaysPatterns, metadata: { sessionApproval } } },
  }
}

type Decision = { readonly path: string; readonly body: unknown }

function decisionServer(refuseAlways: boolean) {
  const decisions: Decision[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const text = await request.text()
      const body: unknown = text.length === 0 ? null : JSON.parse(text)
      decisions.push({ path: new URL(request.url).pathname, body })
      const always = typeof body === "object" && body !== null && "decision" in body && body.decision === "allow_always"
      if (refuseAlways && always)
        return Response.json({ error: { code: "allow_always_not_permitted", message: "no" } }, { status: 409 })
      return new Response(null, { status: 204 })
    },
  })
  return { server, decisions, caller: { url: `http://127.0.0.1:${server.port}`, password: "p", workspace: "w" } }
}

describe("approval replies", () => {
  it("answers each approval with the scripted reply and denies the rest", async () => {
    const { server, decisions, caller: live } = decisionServer(false)
    try {
      const collected = emptyCollected(["always"])
      await absorb(live, "ses_root", approvalFrame("ap_1", true, ["echo *"]), collected)
      await absorb(live, "ses_root", approvalFrame("ap_2", false, []), collected)
      expect(decisions).toEqual([
        { path: "/api/v1/approvals/ap_1/decision", body: { decision: "allow_always" } },
        { path: "/api/v1/approvals/ap_2/decision", body: { decision: "deny", automated: true } },
      ])
      expect(collected.offers).toEqual([
        { sessionApproval: true, alwaysPatterns: ["echo *"] },
        { sessionApproval: false, alwaysPatterns: [] },
      ])
      expect(collected.refusals).toEqual([])
      expect(collected.problems).toEqual([])
    } finally {
      server.stop(true)
    }
  })

  it("records a refused reply by its code and then denies the approval so the turn can end", async () => {
    const { server, decisions, caller: live } = decisionServer(true)
    try {
      const collected = emptyCollected(["always"])
      await absorb(live, "ses_root", approvalFrame("ap_1", false, []), collected)
      expect(collected.refusals).toEqual(["allow_always_not_permitted"])
      expect(decisions.map((decision) => decision.body)).toEqual([
        { decision: "allow_always" },
        { decision: "deny", automated: true },
      ])
      expect(collected.problems).toEqual([])
    } finally {
      server.stop(true)
    }
  })
})

describe("secret findings", () => {
  it("records the kinds of every finding in the turn, blocked or not", async () => {
    const collected = emptyCollected()
    expect(collected.secretFindings).toBeNull()
    await absorb(
      caller,
      "ses_root",
      {
        event: "session.secret.detected",
        data: { sessionId: "ses_root", blocked: false, findings: [{ kind: "configured_term" }] },
      },
      collected,
    )
    expect(collected.secretFindings).toEqual(["configured_term"])
    expect(collected.secretBlocked).toBe(false)
  })
})

describe("steps after the first approval", () => {
  it("runs once, after the first reply is sent, and reports its failures as turn problems", async () => {
    const { server, decisions, caller: live } = decisionServer(false)
    try {
      const seen: number[] = []
      const collected = emptyCollected(["always"], async () => {
        seen.push(decisions.length)
        return ["the step after the approval failed"]
      })
      await absorb(live, "ses_root", approvalFrame("ap_1", true, ["echo a"]), collected)
      await absorb(live, "ses_root", approvalFrame("ap_2", true, ["echo a"]), collected)
      expect(seen).toEqual([1])
      expect(collected.problems).toEqual(["the step after the approval failed"])
    } finally {
      server.stop(true)
    }
  })
})

describe("what an unfinished turn was waiting on", () => {
  it("names the tool calls that neither succeeded nor failed", async () => {
    const collected = emptyCollected()
    await absorb(caller, "ses_root", toolBlock("ses_root", "call_1", "succeeded"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_root", "call_2", "running"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_root", "call_3", "queued"), collected)
    await absorb(caller, "ses_root", toolBlock("ses_root", "call_4", "failed"), collected)
    expect(openWork(collected)).toEqual(["the tool call bash (call_2) never finished", "the tool call bash (call_3) never finished"])
  })

  it("names an approval of the turn the harness could not read, so it was never answered", async () => {
    const collected = emptyCollected()
    await absorb(
      caller,
      "ses_root",
      { event: "approval.requested", data: { approval: { id: "ap_1", sessionId: "ses_root", alwaysPatterns: null } } },
      collected,
    )
    expect(collected.approvals).toBe(0)
    expect(openWork(collected)).toEqual(["the approval ap_1 could not be read, so it was never answered"])
  })

  it("leaves out approvals of sessions outside the turn", async () => {
    const collected = emptyCollected()
    await absorb(
      caller,
      "ses_root",
      { event: "approval.requested", data: { approval: { id: "ap_1", sessionId: "ses_other", alwaysPatterns: null } } },
      collected,
    )
    expect(openWork(collected)).toEqual([])
  })

  it("names a question of the turn the engine would not let the harness dismiss", async () => {
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(null, { status: 409 }) })
    try {
      const collected = emptyCollected()
      await absorb(
        { url: `http://127.0.0.1:${server.port}`, password: "p", workspace: "w" },
        "ses_root",
        questionFrame("qn_1", "ses_root"),
        collected,
      )
      expect(openWork(collected)).toEqual(["the engine asked the question qn_1 and refused its dismissal (409)"])
    } finally {
      server.stop(true)
    }
  })

  it("is empty when the turn left nothing open", () => {
    expect(openWork(emptyCollected())).toEqual([])
  })
})

function questionFrame(id: string, sessionId: string) {
  return { event: "question.requested", data: { question: { id, sessionId, items: [] } } }
}

describe("questions the engine asks", () => {
  it("are dismissed, as a person closing the prompt would, so the turn can go on", async () => {
    const { server, decisions, caller: live } = decisionServer(false)
    try {
      const collected = emptyCollected()
      await absorb(live, "ses_root", questionFrame("qn_1", "ses_root"), collected)
      await absorb(live, "ses_root", questionFrame("qn_2", "ses_other"), collected)
      expect(decisions.map((decision) => decision.path)).toEqual(["/api/v1/questions/qn_1/dismissal"])
      expect(collected.questions).toBe(1)
      expect(openWork(collected)).toEqual([])
      expect(collected.problems).toEqual([])
    } finally {
      server.stop(true)
    }
  })
})
