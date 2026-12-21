import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { ChatAgentOption } from "@/types/agent-persona"

type PickerModule = typeof import("./agent-picker")
type SolidWeb = typeof import("solid-js/web")
type Solid = typeof import("solid-js")

const registeredHere = !GlobalRegistrator.isRegistered
let picker: PickerModule
let web: SolidWeb
let solid: Solid

beforeAll(async () => {
  if (registeredHere) GlobalRegistrator.register()
  web = await import("solid-js/web")
  solid = await import("solid-js")
  picker = await import("./agent-picker")
})

afterAll(async () => {
  if (registeredHere) await GlobalRegistrator.unregister()
})

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.innerHTML = ""
})

const AGENTS: ChatAgentOption[] = [
  { name: "analyst", description: "Reads the numbers", color: "#0EA5E9" },
  { name: "writer" },
]

function Harness(props: { agents: ChatAgentOption[]; selected: string; variant: "default" | "composer" }) {
  const [resource] = solid.createResource(() => props.agents)
  const [selection, setSelection] = solid.createSignal<string | null>(props.selected)
  const binding = {
    resource,
    selection,
    updateSelection: (name: string | null) => {
      setSelection(name)
    },
    labelForAgent: (name: string | null) => name ?? "Agent",
  }
  return <picker.AgentPicker agents={binding} variant={props.variant} />
}

function mount(selected: string, variant: "default" | "composer", agents = AGENTS) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  disposers.push(web.render(() => <Harness agents={agents} selected={selected} variant={variant} />, host))
  return host
}

const fillOf = (dot: Element | null) =>
  dot instanceof HTMLElement ? dot.style.getPropertyValue("--agent-dot-fill") : null

describe("AgentPicker agent colour", () => {
  it("marks the composer agent icon with the selected agent's colour", () => {
    const host = mount("analyst", "composer")
    const badge = host.querySelector('[data-slot="composer-agent-icon"] [data-component="agent-dot"]')
    expect(badge?.getAttribute("aria-hidden")).toBe("true")
    expect(fillOf(badge)).toBe("#0EA5E9")
  })

  it("keeps the plain agent icon when the selected agent has no colour", () => {
    const host = mount("writer", "composer")
    expect(host.querySelector('[data-slot="composer-agent-icon"]')).not.toBeNull()
    expect(host.querySelector('[data-slot="composer-agent-icon"] [data-component="agent-dot"]')).toBeNull()
  })

  it("puts a dot before every agent in the open list, in its own colour or the theme default", () => {
    const host = mount("writer", "composer")
    host.querySelector<HTMLButtonElement>(".webui-composer-dropdown-trigger")?.click()
    const rows = Array.from(document.querySelectorAll('[role="option"]'))
    expect(rows.map((row) => row.querySelector("span.flex-1")?.textContent)).toEqual(["analyst", "writer"])
    expect(rows.map((row) => fillOf(row.querySelector('[data-component="agent-dot"]')))).toEqual(["#0EA5E9", ""])
  })

  it("shows the selected agent's dot beside the plain select", () => {
    const host = mount("analyst", "default")
    const dot = host.querySelector('[data-component="agent-dot"]')
    expect(fillOf(dot)).toBe("#0EA5E9")
    expect(dot?.nextElementSibling?.tagName).toBe("SELECT")
  })

  it("never writes a colour that is not a six digit hex into a style", () => {
    const hostile: ChatAgentOption[] = [{ name: "analyst", color: "#0ea5e9;background:url(https://example.test/x)" }]
    const host = mount("analyst", "composer", hostile)
    expect(host.querySelector('[data-slot="composer-agent-icon"] [data-component="agent-dot"]')).toBeNull()
    host.querySelector<HTMLButtonElement>(".webui-composer-dropdown-trigger")?.click()
    expect(fillOf(document.querySelector('[role="option"] [data-component="agent-dot"]'))).toBe("")
  })
})
