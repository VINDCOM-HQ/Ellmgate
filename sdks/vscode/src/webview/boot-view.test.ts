import { describe, expect, it } from "bun:test"
import { parseHostMessage, parseWebviewMessage, type BootAction, type BootProblem } from "../panel/protocol"
import { bootScreen, initialState, reduce, type ChatState } from "./store"
import { BootLoading, BootProblemCard } from "./boot-view"
import { bootActionLabel, bootStageText } from "./boot-text"

type RenderedNode = string | RenderedElement

interface RenderedElement {
  tag: string
  props: Readonly<Record<string, unknown>>
  children: RenderedNode[]
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null
}

function render(node: unknown): RenderedNode[] {
  if (typeof node === "string" || typeof node === "number") return [String(node)]
  if (Array.isArray(node)) return node.flatMap(render)
  if (!isRecord(node)) return []
  const props = isRecord(node.props) ? node.props : {}
  if (typeof node.type === "function") return render(Reflect.apply(node.type, undefined, [props]))
  if (typeof node.type !== "string") return []
  return [{ tag: node.type, props, children: render(props.children) }]
}

function elementsOf(nodes: RenderedNode[]): RenderedElement[] {
  return nodes.flatMap((node) => (typeof node === "string" ? [] : [node, ...elementsOf(node.children)]))
}

function textOf(nodes: RenderedNode[]): string {
  return nodes.map((node) => (typeof node === "string" ? node : textOf(node.children))).join("")
}

function deliver(state: ChatState, raw: unknown): ChatState {
  const message = parseHostMessage(raw)
  if (!message) throw new Error(`host message did not parse: ${JSON.stringify(raw)}`)
  return reduce(state, { kind: "host", message })
}

const problem: BootProblem = {
  title: "The Ellmgate engine could not start.",
  lines: ["The engine's reason is below."],
  detail: "The Ellmgate engine stopped while starting (exit code 1).",
  actions: ["retry", "showLog"],
}

describe("the chat view before the engine answers", () => {
  it("shows the loading screen, never a blank view, before any host message", () => {
    expect(bootScreen(initialState)).toBe("loading")
    const text = textOf(render(BootLoading({ stage: initialState.bootStage })))
    expect(text).toContain("Starting Ellmgate")
    expect(text).toContain("Starting the Ellmgate engine…")
  })

  it("follows the boot stage the host reports", () => {
    const state = deliver(initialState, { type: "boot.progress", stage: "reading_settings" })
    expect(state.bootStage).toBe("reading_settings")
    expect(bootScreen(state)).toBe("loading")
    expect(textOf(render(BootLoading({ stage: state.bootStage })))).toContain(
      "Getting the sign-in settings from your admin console…",
    )
  })

  it("returns every open view to loading when a retry starts", () => {
    const chatting = deliver(initialState, { type: "panel.initialised", mode: "community", licenseBlocked: false })
    const retrying = deliver(chatting, { type: "boot.progress", stage: "starting_engine" })
    expect(bootScreen(retrying)).toBe("loading")
  })

  it("moves to the chat once the panel is initialised", () => {
    const state = deliver(initialState, { type: "panel.initialised", mode: "community", licenseBlocked: false })
    expect(bootScreen(state)).toBe("chat")
  })

  it("moves to sign-in when the host asks for it", () => {
    const state = deliver(initialState, { type: "sign_in.required", method: "password" })
    expect(state.loginRequired).toBe(true)
    expect(bootScreen(state)).toBe("chat")
  })
})

describe("the startup problem card", () => {
  it("replaces the loading screen with the reason and its actions", () => {
    const state = deliver(initialState, { type: "boot.problem", problem })
    expect(bootScreen(state)).toBe("problem")
    const card = render(BootProblemCard({ problem, onAction: () => undefined }))
    const text = textOf(card)
    expect(text).toContain("The Ellmgate engine could not start.")
    expect(text).toContain("exit code 1")
    expect(elementsOf(card).some((element) => element.props.role === "alert")).toBe(true)
    const buttons = elementsOf(card).filter((element) => element.tag === "button")
    expect(buttons.map((button) => textOf([button]))).toEqual(["Try again", "Show Log"])
    expect(buttons[0]?.props.class).toBe("eg-btn eg-btn--primary")
  })

  it("sends the chosen action", () => {
    const chosen: BootAction[] = []
    const card = render(BootProblemCard({ problem, onAction: (action) => chosen.push(action) }))
    const buttons = elementsOf(card).filter((element) => element.tag === "button")
    for (const button of buttons) {
      const click = button.props.onClick
      if (typeof click === "function") click()
    }
    expect(chosen).toEqual(["retry", "showLog"])
  })

  it("goes back to loading on a retry", () => {
    const failed = deliver(initialState, { type: "boot.problem", problem })
    const retried = reduce(failed, { kind: "bootAction", action: "retry" })
    expect(bootScreen(retried)).toBe("loading")
    expect(retried.bootProblem).toBeUndefined()
    expect(reduce(failed, { kind: "bootAction", action: "showLog" }).bootProblem).toEqual(problem)
  })

  it("renders hostile engine output as text", () => {
    const hostile = { ...problem, detail: '<img src=x onerror="alert(1)">' }
    const card = render(BootProblemCard({ problem: hostile, onAction: () => undefined }))
    expect(elementsOf(card).some((element) => element.tag === "img")).toBe(false)
    expect(textOf(card)).toContain('<img src=x onerror="alert(1)">')
  })
})

describe("boot messages", () => {
  it("accept only known actions from the webview", () => {
    expect(parseWebviewMessage({ type: "boot.action", action: "enrolmentStatus" })?.type).toBe("boot.action")
    expect(parseWebviewMessage({ type: "boot.action", action: "runShell" })).toBeUndefined()
    expect(parseWebviewMessage({ type: "boot.action", action: "enrol" })).toBeUndefined()
    expect(parseWebviewMessage({ type: "boot.action", action: "unenrol" })).toBeUndefined()
  })

  it("reject a problem with no title or too many actions", () => {
    expect(parseHostMessage({ type: "boot.problem", problem: { ...problem, title: "" } })).toBeUndefined()
    const actions = ["retry", "enrolmentStatus", "showLog", "retry", "enrolmentStatus", "showLog"]
    expect(parseHostMessage({ type: "boot.problem", problem: { ...problem, actions } })).toBeUndefined()
  })

  it("label every action and stage", () => {
    for (const action of ["retry", "enrolmentStatus", "showLog"] as const) {
      expect(bootActionLabel(action).length).toBeGreaterThan(0)
    }
    expect(bootStageText("starting_engine")).toBe("Starting the Ellmgate engine…")
  })
})
