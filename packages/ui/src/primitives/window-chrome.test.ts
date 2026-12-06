import { describe, expect, it } from "bun:test"
import { WINDOW_CHROME_ATTRIBUTE, isWindowChrome, keepOpenForWindowChrome } from "./window-chrome"

function element(insideChrome: boolean) {
  const asked: string[] = []
  return {
    asked,
    node: {
      closest: (selector: string) => {
        asked.push(selector)
        return insideChrome ? {} : null
      },
    },
  }
}

function interaction(target: unknown) {
  const record = { prevented: false }
  const event = {
    detail: { originalEvent: { target } },
    preventDefault: () => {
      record.prevented = true
    },
  }
  return { event, record }
}

describe("isWindowChrome", () => {
  it("looks for the window chrome marker above the target", () => {
    const inside = element(true)
    expect(isWindowChrome(inside.node)).toBe(true)
    expect(inside.asked).toEqual([`[${WINDOW_CHROME_ATTRIBUTE}]`])
  })

  it("does not treat page content, text or missing targets as chrome", () => {
    expect(isWindowChrome(element(false).node)).toBe(false)
    expect(isWindowChrome(null)).toBe(false)
    expect(isWindowChrome("button")).toBe(false)
    expect(isWindowChrome({})).toBe(false)
  })
})

describe("keepOpenForWindowChrome", () => {
  it("keeps a dialog open when the press lands on a caption button", () => {
    const { event, record } = interaction(element(true).node)
    keepOpenForWindowChrome(event)
    expect(record.prevented).toBe(true)
  })

  it("lets a press on the page outside the dialog close it as before", () => {
    const { event, record } = interaction(element(false).node)
    keepOpenForWindowChrome(event)
    expect(record.prevented).toBe(false)
  })
})
