import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { h, render } from "preact"
import type { AgentSummary } from "../panel/protocol"
import { Composer, type ComposerProps } from "./composer"
import { initialState, reduce, type ChatState } from "./store"

beforeAll(() => GlobalRegistrator.register())
afterEach(() => render(null, document.body))
afterAll(async () => {
  render(null, document.body)
  await GlobalRegistrator.unregister()
})

const noop = () => undefined
const PROPS: Omit<ComposerProps, "state"> = {
  input: "",
  isShellMode: false,
  showJump: false,
  onJump: noop,
  onInput: noop,
  onKeyDown: noop,
  onSend: noop,
  onImprove: noop,
  onStop: noop,
  onRemoveContext: noop,
  onSelectAgent: noop,
  onAttach: noop,
  onRemoveAttachment: noop,
  onDropFiles: noop,
}

function withAgents(agents: AgentSummary[]): ChatState {
  return reduce(initialState, { kind: "host", message: { type: "agent.list.changed", agents } })
}

function show(state: ChatState): HTMLElement | null {
  render(h(Composer, { ...PROPS, state }), document.body)
  return document.querySelector<HTMLElement>(".eg-agent-dot")
}

describe("composer agent chip", () => {
  it("shows a decorative dot in the selected agent's colour before the agent list", () => {
    const dot = show(withAgents([{ name: "review", isDefault: true, color: "#7C3AED" }, { name: "build" }]))
    expect(dot?.getAttribute("aria-hidden")).toBe("true")
    expect(dot?.style.backgroundColor.toLowerCase()).toMatch(/#7c3aed|rgb\(124, 58, 237\)/)
    expect(dot?.nextElementSibling?.tagName).toBe("SELECT")
    expect(dot?.parentElement?.classList.contains("eg-select--agent")).toBe(true)
  })

  it("follows the selection and drops the dot for an agent without a colour", () => {
    const state = withAgents([{ name: "review", isDefault: true, color: "#7C3AED" }, { name: "build" }])
    expect(show(reduce(state, { kind: "selectAgent", agent: "build" }))).toBeNull()
    expect(document.querySelector(".eg-select--agent")).toBeNull()
    expect(document.querySelector(".eg-select--chip select")).not.toBeNull()
  })

  it("never styles the chip with a colour that is not a six digit hex", () => {
    const hostile: AgentSummary = { name: "review", isDefault: true }
    const state = withAgents([hostile])
    const tampered: ChatState = {
      ...state,
      agents: state.agents.map((agent) => ({ ...agent, color: "red;background:url(https://example.test/x)" })),
    }
    expect(show(tampered)).toBeNull()
  })
})
