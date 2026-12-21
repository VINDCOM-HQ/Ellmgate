import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { ChatAgentOption } from "@/types/agent-persona"
import type { SubagentRun } from "@/utils/subagent-runs"

type BadgesModule = typeof import("./subagent-task-badges")
type SolidWeb = typeof import("solid-js/web")

const registeredHere = !GlobalRegistrator.isRegistered
let badges: BadgesModule
let web: SolidWeb

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  badges = await import("./subagent-task-badges")
})

afterAll(async () => {
  if (registeredHere) await GlobalRegistrator.unregister()
})

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
})

function run(id: string, subagentType: string): SubagentRun {
  return { id, subagentType, description: "Check the figures", prompt: "Check", status: "running", response: "" }
}

function mount(runs: SubagentRun[], options: ChatAgentOption[]) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  disposers.push(web.render(() => <badges.SubagentTaskBadges runs={() => runs} agentOptions={() => options} />, host))
  return host
}

const edgeOf = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-testid="subagent-badge-${id}"]`)?.style.getPropertyValue("border-left")

describe("SubagentTaskBadges agent colour", () => {
  it("edges a badge in the agent's colour when the agent list has a valid one", () => {
    const host = mount([run("a", "analyst")], [{ name: "analyst", color: "#0EA5E9" }])
    expect(edgeOf(host, "a")).toMatch(/^2px solid (#0ea5e9|rgb\(14, 165, 233\))$/i)
  })

  it("leaves the badge unedged for a missing or malformed colour", () => {
    const host = mount(
      [run("a", "analyst"), run("b", "explore")],
      [{ name: "analyst", color: "#0ea5e9;background:url(https://example.test/x)" }],
    )
    expect(edgeOf(host, "a")).toBe("")
    expect(edgeOf(host, "b")).toBe("")
  })
})
