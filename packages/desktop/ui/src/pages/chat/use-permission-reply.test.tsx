import { afterEach, describe, expect, test } from "bun:test"
import { Toast as Kobalte } from "@kobalte/core/toast"
import { connectEngine } from "@ellmgate-ai/sdk"
import { createFakeEngine, recordedExchange, type FakeEngine } from "@ellmgate-ai/sdk/testing"
import { createGlobalEmitter } from "@solid-primitives/event-bus"
import { createRoot } from "solid-js"
import { render } from "solid-js/web"
import type { FramesByName, useDirectoryClient } from "@/context/engine/directory-client"
import { createPermissionReply } from "./use-permission-reply"

const WORKSPACE = "/home/dev/projects/atlas"
const FAILURE_TITLE = "The approval reply was not accepted"
const UNKNOWN_ERROR = "Something went wrong"

const refusal = recordedExchange("decideApproval", "always-forbidden")
const APPROVAL_ID = refusal.request.pathParams?.approvalId ?? "ap_01jcz8k3m5n6p7q8r9s0t00001"

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

function directoryClientFor(engine: FakeEngine): ReturnType<typeof useDirectoryClient> {
  return {
    directory: WORKSPACE,
    client: connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: WORKSPACE, throwOnError: true }),
    event: createGlobalEmitter<FramesByName>(),
    url: engine.baseUrl,
  }
}

function mountToasts() {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(
    render(
      () => (
        <Kobalte.Region>
          <Kobalte.List />
        </Kobalte.Region>
      ),
      host,
    ),
  )
  return host
}

function refusingEngineReply() {
  const engine = createFakeEngine({ cases: { decideApproval: "always-forbidden" } })
  const reply = createRoot((dispose) => {
    mounted.push(dispose)
    return createPermissionReply({
      dirClient: directoryClientFor(engine),
      approvalId: () => APPROVAL_ID,
      failureTitle: () => FAILURE_TITLE,
      unknownErrorText: () => UNKNOWN_ERROR,
    })
  })
  return { engine, reply }
}

const decisionsSent = (engine: FakeEngine) =>
  engine
    .received()
    .filter((request) => request.operationId === "decideApproval")
    .map((request) => ({ approvalId: request.pathParams.approvalId, body: request.body }))

const refusalMessage = () => {
  const body = refusal.response.body
  if (typeof body !== "object" || body === null || !("error" in body)) throw new Error("no recorded refusal body")
  const error = body.error
  if (typeof error !== "object" || error === null || !("message" in error) || !("code" in error))
    throw new Error("no recorded refusal error")
  return { code: String(error.code), message: String(error.message) }
}

describe("permission reply refused by policy", () => {
  test("the recorded engine refusal is a 409 allow_always_not_permitted", () => {
    expect(refusal.response.status).toBe(409)
    expect(refusalMessage().code).toBe("allow_always_not_permitted")
  })

  test("shows an error toast with the engine's message when an always reply is refused with allow_always_not_permitted", async () => {
    const toasts = mountToasts()
    const { engine, reply } = refusingEngineReply()

    await reply.answer("allow_always")
    await settle()

    expect(decisionsSent(engine)).toEqual([{ approvalId: APPROVAL_ID, body: { decision: "allow_always" } }])
    const notice = toasts.querySelector('[data-component="notice"]')
    expect(notice?.getAttribute("data-tone")).toBe("error")
    expect(toasts.querySelector('[data-slot="notice-title"]')?.textContent).toBe(FAILURE_TITLE)
    expect(toasts.querySelector('[data-slot="notice-desc"]')?.textContent).toBe(refusalMessage().message)
  })

  test("keeps the approval prompt answerable after the engine refuses an always reply, so the user can still allow once or deny", async () => {
    mountToasts()
    const { engine, reply } = refusingEngineReply()

    const pending = reply.answer("allow_always")
    expect(reply.busy()).toBe(true)
    await pending

    expect(reply.busy()).toBe(false)
    await reply.answer("allow_once")
    expect(decisionsSent(engine).map((sent) => sent.body)).toEqual([
      { decision: "allow_always" },
      { decision: "allow_once" },
    ])
  })
})
