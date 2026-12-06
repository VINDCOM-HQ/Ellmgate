import { afterEach, describe, expect, test } from "bun:test"
import {
  GHOST_ATTR,
  appendGhostSpan,
  createTextFragment,
  currentRange,
  getCursorPosition,
  getNodeLength,
  getTextLength,
  nodeRole,
  removeGhostSpan,
  selectRange,
  setCursorPosition,
  setRangeEdge,
} from "./editor-dom"

const mounted: HTMLElement[] = []

function mount(...nodes: Node[]) {
  const host = document.createElement("div")
  host.append(...nodes)
  document.body.append(host)
  mounted.push(host)
  return host
}

function chip(label: string, kind = "file") {
  const element = document.createElement("span")
  element.dataset.type = kind
  element.textContent = label
  return element
}

afterEach(() => {
  mounted.splice(0).forEach((host) => host.remove())
})

describe("editor dom text model", () => {
  test("multi-line text becomes text, br and placeholder nodes", () => {
    const host = mount(createTextFragment("one\n\ntwo"))
    const shape = Array.from(host.childNodes).map((node) => (nodeRole(node) === "break" ? "<br>" : node.textContent))
    expect(shape).toEqual(["one", "<br>", "\u200B", "<br>", "two"])
  })

  test("single-line empty text produces no nodes", () => {
    expect(mount(createTextFragment("")).childNodes.length).toBe(0)
  })

  test("lengths count breaks as one and skip placeholders and ghosts", () => {
    const ghost = document.createElement("span")
    ghost.setAttribute(GHOST_ATTR, "")
    ghost.textContent = "spoken"
    const host = mount(document.createTextNode("x\u200By"), document.createElement("br"), ghost)
    expect(getNodeLength(host.childNodes[0]!)).toBe(2)
    expect(getNodeLength(host.childNodes[1]!)).toBe(1)
    expect(getNodeLength(ghost)).toBe(0)
    expect(getTextLength(host)).toBe(3)
  })
})

describe("editor dom caret", () => {
  test("caret positions round-trip across text, pills and breaks", () => {
    const host = mount(
      document.createTextNode("ab"),
      chip("@x.ts"),
      document.createElement("br"),
      document.createTextNode("cd"),
    )
    for (const position of [0, 1, 2, 7, 8, 9, 10]) {
      setCursorPosition(host, position)
      expect(getCursorPosition(host)).toBe(position)
    }
  })

  test("positions past the end fall back to the end of the content", () => {
    const host = mount(document.createTextNode("abc"))
    setCursorPosition(host, 99)
    expect(getCursorPosition(host)).toBe(3)
  })

  test("caret outside the editor reads as zero", () => {
    const host = mount(document.createTextNode("abc"))
    const other = mount(document.createTextNode("zzz"))
    setCursorPosition(other, 2)
    expect(getCursorPosition(host)).toBe(0)
  })

  test("setRangeEdge selects a span covering a pill", () => {
    const host = mount(document.createTextNode("hi "), chip("@agent", "agent"), document.createTextNode(" yo"))
    const range = document.createRange()
    range.selectNodeContents(host)
    setRangeEdge(host, range, "start", 3)
    setRangeEdge(host, range, "end", 9)
    expect(range.toString()).toBe("@agent")
  })
})

describe("voice ghost span", () => {
  test("appending replaces any previous ghost and empty text removes it", () => {
    const host = mount(document.createTextNode("draft"))
    appendGhostSpan(host, "hello")
    appendGhostSpan(host, "hello there")
    const ghosts = host.querySelectorAll(`[${GHOST_ATTR}]`)
    expect(ghosts.length).toBe(1)
    expect(ghosts[0]?.textContent).toBe(" hello there|")
    appendGhostSpan(host, "")
    expect(host.querySelector(`[${GHOST_ATTR}]`)).toBeNull()
    appendGhostSpan(host, "again")
    removeGhostSpan(host)
    expect(host.querySelector(`[${GHOST_ATTR}]`)).toBeNull()
  })
})

describe("editor dom selection", () => {
  test("selectRange applies a non-collapsed range that currentRange reads back", () => {
    const text = document.createTextNode("hello")
    mount(text)
    const range = document.createRange()
    range.setStart(text, 1)
    range.setEnd(text, 4)
    selectRange(range)
    expect(currentRange()?.toString()).toBe("ell")
  })

  test("currentRange is undefined without a selection", () => {
    document.getSelection()?.removeAllRanges()
    expect(currentRange()).toBeUndefined()
  })
})
