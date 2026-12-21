import { afterEach, describe, expect, test } from "bun:test"
import type { AgentProfile } from "@ellmgate-ai/sdk"
import { render } from "solid-js/web"
import { AgentColorDot, AgentPickerOption } from "./agent-picker-option"

const REVIEWER: AgentProfile = {
  name: "reviewer",
  description: "Reviews a change against the house coding standards",
  mode: "primary",
  toolRules: [],
}

const mounted: (() => void)[] = []

afterEach(() => {
  mounted.splice(0).forEach((dispose) => dispose())
  document.body.innerHTML = ""
})

function mount(agent: AgentProfile | undefined) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(render(() => <AgentPickerOption agent={agent} />, host))
  return host
}

function mountDot(agent: AgentProfile | undefined) {
  const host = document.createElement("div")
  document.body.appendChild(host)
  mounted.push(render(() => <AgentColorDot agent={agent} />, host))
  return host
}

function dotFill(host: HTMLElement) {
  const dot = host.querySelector<HTMLElement>('[data-component="agent-dot"]')
  return dot?.style.getPropertyValue("--agent-dot-fill")
}

describe("composer agent picker option", () => {
  test("shows each agent's description under its name in the composer agent picker", () => {
    const host = mount(REVIEWER)
    expect(host.querySelector('[data-slot="agent-option-name"]')?.textContent).toBe(REVIEWER.name)
    expect(host.querySelector('[data-slot="agent-option-description"]')?.textContent).toBe(REVIEWER.description)
  })

  test("shows only the name when the agent has no description", () => {
    const host = mount({ ...REVIEWER, description: undefined })
    expect(host.querySelector('[data-slot="agent-option-name"]')?.textContent).toBe(REVIEWER.name)
    expect(host.querySelector('[data-slot="agent-option-description"]')).toBeNull()
  })

  test("renders nothing for an empty option", () => {
    const host = mount(undefined)
    expect(host.textContent).toBe("")
  })

  test("puts a decorative dot in the agent's colour beside its name", () => {
    const host = mount({ ...REVIEWER, color: "#7c3aed" })
    const dot = host.querySelector('[data-component="agent-dot"]')
    expect(dot?.getAttribute("aria-hidden")).toBe("true")
    expect(dotFill(host)).toBe("#7c3aed")
  })
})

describe("composer agent colour dot", () => {
  test("falls back to the built-in role token when the agent has no colour", () => {
    expect(dotFill(mountDot({ ...REVIEWER, name: "plan" }))).toBe("var(--agent-plan)")
  })

  test("leaves the theme default for an agent with no colour and no role", () => {
    expect(dotFill(mountDot(REVIEWER))).toBe("")
  })

  test("never writes a colour that is not a six digit hex into the style", () => {
    const hostile = ["red;background:url(https://example.test/x)", "#123", "#1234567", "var(--primary)"]
    const fills = hostile.map((color) => dotFill(mountDot({ ...REVIEWER, name: "build", color })))
    expect(fills).toEqual(hostile.map(() => "var(--agent-build)"))
  })

  test("renders nothing when no agent is selected", () => {
    expect(mountDot(undefined).innerHTML).toBe("")
  })
})
