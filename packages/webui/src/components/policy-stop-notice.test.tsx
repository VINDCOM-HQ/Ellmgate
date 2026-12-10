import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { PolicyChoice, PolicyStopView } from "@/utils/policy-turn-notice"

type NoticeModule = typeof import("./policy-stop-notice")
type SolidWeb = typeof import("solid-js/web")

const registeredHere = !GlobalRegistrator.isRegistered
let notice: NoticeModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  notice = await import("./policy-stop-notice")
})

afterAll(async () => {
  if (registeredHere) await GlobalRegistrator.unregister()
})

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
})

const STOPPED: PolicyStopView = {
  title: null,
  text: "Your organisation's policy blocked network access. The agent stopped so you can review.",
  held: false,
  actions: true,
}

function mount(view: PolicyStopView, busy = false) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  const chosen: PolicyChoice[] = []
  const dispose = web.render(
    () => <notice.PolicyStopNotice view={view} busy={busy} onChoose={(choice) => chosen.push(choice)} />,
    host,
  )
  disposers.push(dispose)
  const buttons = () => Array.from(host.querySelectorAll("button"))
  return { host, chosen, buttons }
}

describe("PolicyStopNotice", () => {
  it("shows the calm notice with Retry and Continue without it as real buttons", () => {
    const view = mount(STOPPED)
    expect(view.host.querySelector('[role="status"]')?.textContent).toBe(STOPPED.text)
    expect(view.buttons().map((button) => button.textContent?.trim())).toEqual(["Retry", "Continue without it"])
    expect(view.buttons().every((button) => button.getAttribute("type") === "button")).toBe(true)
    expect(view.host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(notice.POLICY_CHOICES_LABEL)
  })

  it("reports the choice the person made", () => {
    const view = mount(STOPPED)
    view.buttons()[0]?.click()
    view.buttons()[1]?.click()
    expect(view.chosen).toEqual(["retry", "continue"])
  })

  it("marks a paused chat with its title, as an alert, and offers the same choices", () => {
    const view = mount({ ...STOPPED, title: "Paused by your organisation's policy", held: true })
    const card = view.host.querySelector('[data-testid="policy-stop-notice"]')
    expect(card?.hasAttribute("data-held")).toBe(true)
    expect(card?.querySelector("h2")?.textContent).toBe("Paused by your organisation's policy")
    expect(card?.querySelector('[role="alert"]')?.textContent).toBe(STOPPED.text)
    expect(view.buttons().map((button) => button.textContent?.trim())).toEqual(["Retry", "Continue without it"])
  })

  it("offers no choices for a notice without actions", () => {
    const view = mount({ ...STOPPED, actions: false })
    expect(view.buttons()).toHaveLength(0)
  })

  it("does nothing while a choice is already being handled", () => {
    const view = mount(STOPPED, true)
    expect(view.buttons().every((button) => button.disabled)).toBe(true)
    view.buttons()[0]?.click()
    expect(view.chosen).toEqual([])
  })
})
