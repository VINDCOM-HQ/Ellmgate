import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { render } from "solid-js/web"
import { SEND_BLOCKED_STATUS_ID, SendBlockedStatus, sendBlockedText } from "./send-blocked-status"

function mount(initial: string | undefined) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const [message, setMessage] = createSignal(initial)
  const dispose = render(() => <SendBlockedStatus message={message()} />, host)
  const region = () => host.querySelector('[data-slot="prompt-send-blocked"]')
  const cleanup = () => {
    dispose()
    host.remove()
  }
  return { region, setMessage, cleanup }
}

describe("SendBlockedStatus", () => {
  test("keeps one status region mounted and only toggles its text", () => {
    const h = mount(undefined)
    const region = h.region()
    expect(region?.getAttribute("role")).toBe("status")
    expect(region?.getAttribute("id")).toBe(SEND_BLOCKED_STATUS_ID)
    expect(region?.hasAttribute("aria-live")).toBe(false)
    expect(region?.textContent).toBe("")

    h.setMessage("Loading this deployment's configuration…")
    expect(h.region()).toBe(region)
    expect(region?.textContent).toBe("Loading this deployment's configuration…")

    h.setMessage(undefined)
    expect(h.region()).toBe(region)
    expect(region?.textContent).toBe("")
    h.cleanup()
  })
})

describe("sendBlockedText", () => {
  const t = (key: string) => `t:${key}`

  test("explains the first load and a pending configuration differently", () => {
    expect(sendBlockedText("config_loading", t)).toBe("t:compose.wait.loading")
    expect(sendBlockedText("config_pending", t)).toBe("t:compose.wait.pending")
  })

  test("says the working folder is still opening", () => {
    expect(sendBlockedText("folder_resolving", t)).toBe("t:compose.wait.folder")
  })

  test("is empty when sending is allowed", () => {
    expect(sendBlockedText(undefined, t)).toBeUndefined()
  })
})
