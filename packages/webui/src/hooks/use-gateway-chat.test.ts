import { afterEach, describe, expect, it } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { STREAMING_ASSISTANT_ID } from "./gateway-chat-rows"
import { createGatewayClient, GatewayRequestError, type GatewayChatDelta, type GatewayClient, type GatewayMessage, type GatewaySession } from "@/api/gateway-client"
import { useGatewayChat } from "./use-gateway-chat"

const options = { baseUrl: "https://fixture.invalid", enterprise: undefined }
const model = { modelId: "fixture-model", providerId: "fixture" }
const disposals: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose()
})

function harness(impl: Partial<GatewayClient> = {}, enterprise?: EnterpriseConfigContextValue) {
  const client: GatewayClient = {
    ...createGatewayClient(options),
    listSessions: async () => [],
    listFolders: async () => [],
    listMessages: async () => [],
    getSharePolicy: async () => ({ sharingAllowed: false, downloadAllowed: false }),
    ...impl,
  }
  return createRoot((dispose) => {
    disposals.push(dispose)
    return useGatewayChat({ ...options, enterprise }, client)
  })
}

function message(id: string, role: GatewayMessage["role"] = "assistant"): GatewayMessage {
  return {
    id, role, createdAt: "2026-01-01T00:00:00Z", modelId: model.modelId, providerId: model.providerId,
    content: id, parentId: null, tokensCompletion: 1, tokensPrompt: 1,
    personaName: "Fixture Persona",
  }
}

function session(id: string, activeLeafId: string): GatewaySession {
  const timestamp = "2026-01-01T00:00:00Z"
  return {
    id, activeLeafId, title: "fixture", createdAt: timestamp, updatedAt: timestamp,
    archivedAt: null, folderId: null, modelId: null, policyHold: null, providerId: null, tags: [],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((success, failure) => {
    resolve = success
    reject = failure
  })
  return { promise, resolve, reject }
}

const settle = () => new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)))

function streamRequest() {
  const response = deferred<void>()
  let handle: ((event: GatewayChatDelta) => void) | undefined
  return {
    ...response,
    start: (handler: (event: GatewayChatDelta) => void) => {
      handle = handler
      return response.promise
    },
    emit: (event: GatewayChatDelta) => {
      if (!handle) throw new Error("missing synthetic stream")
      handle(event)
    },
  }
}

describe("selected session history", () => {
  it("hides previous rows and sealed-message actions while another session is loading and after deselection", async () => {
    const later = deferred<GatewayMessage[]>()
    const chat = harness({ listMessages: async (id) => id === "a" ? [{ ...message("a1"), sealedContentUnavailable: true }] : later.promise })
    chat.setSelectedSessionId("a")
    await settle()
    expect(chat.messagesForDisplay()?.map((r) => r.info.id)).toEqual(["a1"])
    expect(chat.messageSealedUnavailable("a1")).toBe(true)
    chat.setSelectedSessionId("b")
    expect(chat.messagesForDisplay()).toEqual([])
    expect(chat.messageSealedUnavailable("a1")).toBe(false)
    chat.setSelectedSessionId(null)
    later.resolve([message("b1")])
    await settle()
    expect(chat.messagesForDisplay()).toBeUndefined()
    expect(chat.messageSealedUnavailable("b1")).toBe(false)
  })

  it("keeps an in-flight chat creation from sending a prompt after navigation", async () => {
    const pending = deferred<GatewaySession>()
    const chat = harness({ createSession: () => pending.promise })
    const creating = chat.createSession()
    chat.setSelectedSessionId("existing")
    const timestamp = "2026-01-01T00:00:00Z"
    pending.resolve({
      id: "created", title: "New chat", createdAt: timestamp, updatedAt: timestamp, activeLeafId: null,
      archivedAt: null, folderId: null, modelId: null, policyHold: null, providerId: null, tags: [],
    })
    expect(await creating).toBeNull()
    expect(chat.selectedSessionId()).toBe("existing")
  })

  it("ignores stale failures and late raw data after returning to the original session", async () => {
    const oldA = deferred<GatewayMessage[]>()
    const oldB = deferred<GatewayMessage[]>()
    let visits = 0
    const chat = harness({
      listMessages: async (id) => id === "b" ? oldB.promise : ++visits === 1 ? oldA.promise : [message("a-new")],
    })
    chat.setSelectedSessionId("a")
    chat.setSelectedSessionId("b")
    chat.setSelectedSessionId("a")
    await settle()
    oldA.resolve([message("a-old")])
    oldB.reject(new Error("old B failure"))
    await settle()
    expect(chat.messagesForDisplay()?.map((r) => r.info.id)).toEqual(["a-new"])
    expect(chat.messageSealedUnavailable("a-old")).toBe(false)
    expect(chat.flowError()).toBeNull()
  })
})

describe("live turn ownership", () => {
  it.each(["same", "different"])("isolates a stopped stream from a replacement in a %s session", async (destination) => {
    const old = streamRequest()
    const replacement = streamRequest()
    const requests = [old, replacement]
    const chat = harness({ chatCompletion: (_, __, handler) => requests.shift()!.start(handler) })
    chat.setSelectedSessionId("a")
    const first = chat.sendPrompt("one", model, "First")
    old.emit({ type: "reasoning", thinking: "first preview" })
    expect(chat.thinkingPreview()).toBe("first preview")
    chat.abortStreaming()
    expect(chat.thinkingPreview()).toBe("")
    if (destination === "different") chat.setSelectedSessionId("b")
    const second = chat.sendPrompt("two", model, "Second")
    replacement.emit({ type: "reasoning", thinking: "second preview" })
    old.emit({ type: "reasoning", thinking: "late content" })
    old.emit({ type: "error", message: "late error" })
    old.emit({ type: "done", finishReason: "stop", assistantMessageId: "stale-reply" })
    old.reject(new Error("old request failed"))
    expect(await first).toBe(false)
    expect(chat.thinkingForMessage("stale-reply")).toBeUndefined()
    expect(chat.sending()).toBe(true)
    expect(chat.flowError()).toBeNull()
    expect(chat.thinkingPreview()).toBe("second preview")
    const row = chat.messagesForDisplay()?.at(-1)?.info
    expect(row?.role === "assistant" && row.personaName).toBe("Second")
    replacement.emit({ type: "delta", content: "answer" })
    replacement.resolve()
    expect(await second).toBe(true)
    expect(chat.sending()).toBe(false)
    expect(chat.thinkingPreview()).toBe("")
  })

  it.each(["retry", "edit"])("keeps the historical %s persona and ignores its events after navigation", async (action) => {
    const live = streamRequest()
    const chat = harness({
      listMessages: async (sessionId) => sessionId === "b" ? [] : [
        message("parent", "user"), { ...message("reply"), parentId: "parent", personaName: "Previously resolved" },
      ],
      retryMessage: (_, __, handle) => live.start(handle),
      editMessage: (_, __, ___, handle) => live.start(handle),
    })
    chat.setSelectedSessionId("a")
    await settle()
    const request = action === "retry" ? chat.retryAssistantMessage("reply") : chat.editUserMessage("parent", "edit")
    const row = chat.messagesForDisplay()?.at(-1)?.info
    expect(row?.role === "assistant" && row.personaName).toBe("Fixture Persona")
    chat.setSelectedSessionId("b")
    live.emit({ type: "reasoning", thinking: "stale" })
    live.emit({ type: "compaction", message: "stale" })
    live.reject(new Error("stale"))
    await request
    expect(chat.thinkingPreview()).toBe("")
    expect(chat.compactionNotice()).toBeNull()
    expect(chat.flowError()).toBeNull()
    expect(chat.messagesForDisplay()).toEqual([])
  })

  it("keeps retries neutral when an unpinned prior turn had a resolved default persona", async () => {
    const live = streamRequest()
    const chat = harness({
      listMessages: async () => [
        { ...message("parent", "user"), personaName: null },
        { ...message("reply"), parentId: "parent", personaName: "Old default" },
      ],
      retryMessage: (_, __, handle) => live.start(handle),
    })
    chat.setSelectedSessionId("a")
    await settle()
    const pending = chat.retryAssistantMessage("reply")
    const row = chat.messagesForDisplay()?.at(-1)?.info
    expect(row?.role).toBe("assistant")
    expect(row?.role === "assistant" && row.personaName).toBeUndefined()
    live.resolve()
    await pending
  })

  it("protects the new turn while an old final transcript refresh settles", async () => {
    const delayed = deferred<GatewayMessage[]>()
    const second = streamRequest()
    let loads = 0
    let streams = 0
    const chat = harness({
      listMessages: async () => ++loads === 2 ? delayed.promise : [],
      chatCompletion: async (_, __, handler) => { if (++streams === 2) await second.start(handler) },
    })
    chat.setSelectedSessionId("a")
    await settle()
    const first = chat.sendPrompt("one", model, undefined)
    await settle()
    expect(loads).toBe(2)
    const pending = chat.sendPrompt("two", model, "New")
    second.emit({ type: "reasoning", thinking: "current" })
    delayed.resolve([])
    expect(await first).toBe(false)
    expect(chat.thinkingPreview()).toBe("current")
    expect(chat.sending()).toBe(true)
    second.resolve()
    expect(await pending).toBe(true)
  })

  it("clears preview on completion and limits fragmented reasoning without changing the reply", async () => {
    const live = streamRequest()
    const chat = harness({ chatCompletion: (_, __, handler) => live.start(handler) })
    chat.setSelectedSessionId("a")
    const pending = chat.sendPrompt("one", model, undefined)
    live.emit({ type: "reasoning", thinking: "   first " })
    live.emit({ type: "reasoning", thinking: "second" })
    expect(chat.thinkingPreview()).toBe("first second")
    live.emit({ type: "reasoning", thinking: "x".repeat(2_000_000) })
    live.emit({ type: "reasoning", thinking: "ignored" })
    expect(chat.thinkingPreview()).toBe(`first second${"x".repeat(587)}…`)
    live.emit({ type: "delta", content: "visible" })
    live.emit({ type: "done", finishReason: "stop" })
    expect(chat.thinkingPreview()).toBe("")
    expect(chat.messagesForDisplay()?.at(-1)?.parts[0]).toMatchObject({ text: "visible" })
    live.resolve()
    expect(await pending).toBe(true)
  })
})

describe("completed thinking previews", () => {
  it("uses only the confirmed assistant id and transfers a manual choice and stable view key during refresh", async () => {
    const live = streamRequest()
    const saved = deferred<GatewayMessage[]>()
    let historyReads = 0
    const chat = harness({
      chatCompletion: (_, __, handle) => live.start(handle),
      listMessages: async () => ++historyReads === 1 ? [] : saved.promise,
    })
    chat.setSelectedSessionId("a")
    await settle()
    const pending = chat.sendPrompt("fixture", model, undefined)
    live.emit({ type: "reasoning", thinking: "bounded preview" })
    const viewKey = chat.thinkingForMessage(STREAMING_ASSISTANT_ID)?.viewKey
    expect(viewKey).toBeTruthy()
    chat.setThinkingOpen(STREAMING_ASSISTANT_ID, true)
    live.emit({ type: "done", finishReason: "stop", assistantMessageId: "reply-b" })
    live.resolve()
    await settle()
    expect(chat.messagesForDisplay()?.at(-1)?.info.id).toBe(STREAMING_ASSISTANT_ID)
    expect(chat.thinkingForMessage(STREAMING_ASSISTANT_ID)).toEqual({ text: "bounded preview", manualOpen: true, viewKey })
    chat.setThinkingOpen(STREAMING_ASSISTANT_ID, false)
    saved.resolve([message("parent", "user"), { ...message("reply-b"), parentId: "parent" }])
    expect(await pending).toBe(true)
    expect(chat.messagesForDisplay()?.map((row) => row.info.id)).toEqual(["parent", "reply-b"])
    expect(chat.thinkingForMessage("reply-b")).toEqual({ text: "bounded preview", manualOpen: false, viewKey })
    expect(chat.thinkingForMessage("parent")).toBeUndefined()
    expect(chat.thinkingForMessage(STREAMING_ASSISTANT_ID)).toBeUndefined()
    chat.setThinkingOpen("reply-b", true)
    expect(chat.thinkingForMessage("reply-b")?.manualOpen).toBe(true)
    chat.setSelectedSessionId("b")
    chat.setSelectedSessionId("a")
    expect(chat.thinkingForMessage("reply-b")).toBeUndefined()
  })

  it("keeps the live panel through an early history read that lacks the confirmed row", async () => {
    let rows: GatewayMessage[] = [message("other")]
    const chat = harness({
      listSessions: async () => [session("a", "new-reply")],
      listMessages: async () => rows,
      chatCompletion: async (_, __, emit) => {
        emit({ type: "reasoning", thinking: "fixture preview" })
        emit({ type: "done", finishReason: "length", assistantMessageId: "new-reply" })
      },
    })
    chat.setSelectedSessionId("a")
    await settle()
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.sending()).toBe(false)
    expect(chat.thinkingForMessage("other")).toBeUndefined()
    expect(chat.messagesForDisplay()?.at(-1)?.info.id).toBe(STREAMING_ASSISTANT_ID)
    chat.setThinkingOpen(STREAMING_ASSISTANT_ID, true)
    rows = [{ ...message("new-reply"), parentId: null }]
    await chat.refetchMessages()
    expect(chat.messagesForDisplay()?.map((r) => r.info.id)).toEqual(["new-reply"])
    expect(chat.thinkingForMessage("new-reply")?.manualOpen).toBe(true)
    expect(chat.thinkingForMessage(STREAMING_ASSISTANT_ID)).toBeUndefined()
  })

  it.each([401, 403, 404, 503])("removes the optimistic panel and cached preview after a %i history failure", async (status) => {
    let deny = false
    const chat = harness({
      listSessions: async () => [session("a", "confirmed")],
      listMessages: async () => {
        if (deny) throw new GatewayRequestError(status, "History unavailable")
        return []
      },
      chatCompletion: async (_, __, emit) => {
        emit({ type: "reasoning", thinking: "fixture" })
        emit({ type: "done", finishReason: "stop", assistantMessageId: "confirmed" })
        deny = true
      },
    })
    chat.setSelectedSessionId("a")
    await settle()
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.flowError()).toBe("History unavailable")
    expect(chat.messagesForDisplay()).toEqual([])
    expect(chat.thinkingForMessage("confirmed")).toBeUndefined()
    expect(chat.thinkingForMessage(STREAMING_ASSISTANT_ID)).toBeUndefined()
  })

  it("shows only the active branch and forgets cached previews after deletion or a sealed-content refusal", async () => {
    let leaf = "selected"
    let completedId = "confirmed"
    let rows: GatewayMessage[] = [message("selected")]
    const chat = harness({
      listSessions: async () => [session("a", leaf)],
      listMessages: async () => rows,
      chatCompletion: async (_, __, emit) => {
        emit({ type: "reasoning", thinking: "fixture" })
        emit({ type: "done", finishReason: "stop", assistantMessageId: completedId })
      },
    })
    chat.setSelectedSessionId("a")
    await settle()
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.messagesForDisplay()?.map((row) => row.info.id)).toEqual(["selected"])
    expect(chat.thinkingForMessage("confirmed")).toBeUndefined()
    leaf = "confirmed"
    rows = [message("confirmed")]
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.thinkingForMessage("confirmed")).toBeDefined()
    rows = [{ ...message("confirmed"), sealedContentUnavailable: true }]
    await chat.refetchMessages()
    expect(chat.thinkingForMessage("confirmed")).toBeUndefined()
    completedId = "new"
    leaf = "new"
    rows = [message("new")]
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.thinkingForMessage("new")).toBeDefined()
    rows = []
    await chat.refetchMessages()
    expect(chat.thinkingForMessage("new")).toBeUndefined()
  })

  it.each(["policy_blocked", "policy_block_limit", "content_filter", "error", "transport", "missing-id"])(
    "drops reasoning on %s even if another assistant row appears",
    async (outcome) => {
      const chat = harness({
        listMessages: async () => [message("other")],
        chatCompletion: async (_, __, emit) => {
          emit({ type: "reasoning", thinking: "discarded preview" })
          if (outcome === "error") emit({ type: "error", message: "test error" })
          if (outcome === "transport") throw new Error("test transport")
          emit({
            type: "done",
            finishReason: outcome === "missing-id" || outcome === "error" ? "stop" : outcome,
            assistantMessageId: outcome === "missing-id" ? undefined : "other",
          })
        },
      })
      chat.setSelectedSessionId("a")
      await settle()
      await chat.sendPrompt("fixture", model, undefined)
      expect(chat.thinkingForMessage(STREAMING_ASSISTANT_ID)).toBeUndefined()
      expect(chat.thinkingForMessage("other")).toBeUndefined()
    },
  )

  it("keeps same-session retry ids independent and evicts the oldest of 33 completed previews", async () => {
    let turn = 0
    let rows: GatewayMessage[] = [message("parent", "user")]
    const finish = (emit: (event: GatewayChatDelta) => void) => {
      const id = `reply-${++turn}`
      emit({ type: "reasoning", thinking: `preview ${turn}` })
      emit({ type: "done", finishReason: "stop", assistantMessageId: id })
      rows = [...rows, { ...message(id), parentId: "parent" }]
    }
    const chat = harness({
      listMessages: async () => rows,
      chatCompletion: async (_, __, emit) => finish(emit),
      retryMessage: async (_, __, emit) => finish(emit),
    })
    chat.setSelectedSessionId("a")
    await settle()
    await chat.sendPrompt("fixture", model, undefined)
    chat.setThinkingOpen("reply-1", false)
    await chat.retryAssistantMessage("reply-1")
    expect(chat.thinkingForMessage("reply-1")?.manualOpen).toBe(false)
    expect(chat.thinkingForMessage("reply-2")?.manualOpen).toBeUndefined()
    expect(chat.thinkingForMessage("reply-1")?.viewKey).not.toBe(chat.thinkingForMessage("reply-2")?.viewKey)
    for (let i = 2; i < 33; i++) await chat.retryAssistantMessage(`reply-${i}`)
    expect(chat.thinkingForMessage("reply-1")).toBeUndefined()
    expect(chat.thinkingForMessage("reply-2")?.text).toBe("preview 2")
    expect(chat.thinkingForMessage("reply-33")?.text).toBe("preview 33")
  })

  it("clears completed and live previews and ignores pending frames on identity change or unmount", async () => {
    const [owner, switchOwner] = createSignal("one")
    const enterprise: EnterpriseConfigContextValue = {
      state: {
        adminConsoleUrl: "", configVersion: "", config: {}, branding: {},
        user: { get id() { return owner() }, email: "", displayName: "", enabled: true, roles: [] },
        tenant: { id: "tenant", name: "" }, tokens: { accessToken: "", refreshToken: "", expiresAt: 0 },
      },
      isEnterprise: () => true, updateTokens() {}, updateBranding() {}, updateConfig() {},
    }
    const live = streamRequest()
    let requests = 0
    const chat = harness({
      listMessages: async () => [message("saved")],
      chatCompletion: async (_, __, emit) => {
        if (++requests === 2) return live.start(emit)
        emit({ type: "reasoning", thinking: "fixture preview" })
        emit({ type: "done", finishReason: "stop", assistantMessageId: "saved" })
      },
    }, enterprise)
    chat.setSelectedSessionId("a")
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.thinkingForMessage("saved")?.text).toBe("fixture preview")
    const second = chat.sendPrompt("fixture", model, undefined)
    live.emit({ type: "reasoning", thinking: "live" })
    switchOwner("two")
    expect(chat.selectedSessionId()).toBeNull()
    expect(chat.thinkingForMessage("saved")).toBeUndefined()
    expect(chat.thinkingForMessage(STREAMING_ASSISTANT_ID)).toBeUndefined()
    live.emit({ type: "done", finishReason: "stop", assistantMessageId: "other" })
    live.resolve()
    expect(await second).toBe(false)
    expect(chat.thinkingForMessage("other")).toBeUndefined()
    chat.setSelectedSessionId("new")
    await chat.sendPrompt("fixture", model, undefined)
    expect(chat.thinkingForMessage("saved")).toBeDefined()
    disposals.pop()!()
    expect(chat.thinkingForMessage("saved")).toBeUndefined()
  })
})

describe("session compaction", () => {
  it("keeps errors, notices and in-flight status with their originating session", async () => {
    const first = deferred<{ compacted: boolean; promptTokensAfter?: number }>()
    const second = deferred<{ compacted: boolean; promptTokensAfter?: number }>()
    const chat = harness({ summarizeSession: (id) => id === "a" ? first.promise : second.promise })
    chat.setSelectedSessionId("a")
    const original = chat.summarizeSession(model)
    expect(chat.compacting()).toBe(true)
    chat.setSelectedSessionId("b")
    expect(chat.compacting()).toBe(false)
    const current = chat.summarizeSession(model)
    first.reject(new Error("original summary failed"))
    expect(await original).toBe(false)
    expect(chat.compacting()).toBe(true)
    expect(chat.flowError()).toBeNull()
    expect(chat.compactionNotice()).toBeNull()
    second.resolve({ compacted: true, promptTokensAfter: 17 })
    expect(await current).toBe(true)
    expect(chat.livePromptTokens()).toBe(17)
    expect(chat.compacting()).toBe(false)
  })
})
