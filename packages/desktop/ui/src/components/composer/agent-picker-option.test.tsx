import { afterEach, describe, expect, test } from "bun:test"
import type { AgentProfile } from "@ellmgate-ai/sdk"
import { render } from "solid-js/web"
import { AgentPickerOption } from "./agent-picker-option"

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
})
