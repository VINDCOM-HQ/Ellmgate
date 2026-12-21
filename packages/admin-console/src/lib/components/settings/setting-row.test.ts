import { describe, expect, it } from "bun:test"
import { createRawSnippet } from "svelte"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import { isSingleSentence, learnMoreLabel, settingRowIds } from "./setting-row.ts"

registerSvelteSsr()

const { default: SettingRow } = await import("./SettingRow.svelte")

function inputSnippet(id: string) {
  return createRawSnippet((describedBy: () => string) => ({
    render: () => `<input id="${id}" aria-describedby="${describedBy()}">`,
  }))
}

describe("settingRowIds", () => {
  it("points the control at its help sentence", () => {
    expect(settingRowIds("retention", false)).toEqual({
      help: "retention-help",
      details: "retention-details",
      error: "retention-error",
      describedBy: "retention-help",
    })
  })

  it("adds the error to the description while there is one", () => {
    expect(settingRowIds("retention", true).describedBy).toBe("retention-help retention-error")
  })
})

describe("isSingleSentence", () => {
  it.each([
    "Removes facts older than this many days.",
    "Summarises older messages; in the web app they are not kept.",
    "Compacts at 85.5% of the window.",
  ])("accepts %p", (text) => {
    expect(isSingleSentence(text)).toBe(true)
  })

  it.each(["", "No full stop", "One sentence. Another sentence.", "Is this one? Yes."])("rejects %p", (text) => {
    expect(isSingleSentence(text)).toBe(false)
  })
})

describe("learnMoreLabel", () => {
  it("names what the button does next", () => {
    expect(learnMoreLabel(false)).toBe("Learn more")
    expect(learnMoreLabel(true)).toBe("Show less")
  })
})

describe("SettingRow", () => {
  const copy = {
    label: "Forget facts after",
    help: "Removes facts older than this many days.",
    details: ["Leave blank to keep facts.", "Up to 3650 days."],
  }

  it("labels the control and describes it with the help sentence", () => {
    const html = render(SettingRow, { props: { id: "retention", copy, control: inputSnippet("retention") } }).body
    expect(html).toContain('<label for="retention"')
    expect(html).toContain('id="retention-help"')
    expect(html).toContain('aria-describedby="retention-help"')
  })

  it("keeps the longer explanation behind a collapsed Learn more", () => {
    const html = render(SettingRow, { props: { id: "retention", copy, control: inputSnippet("retention") } }).body
    expect(html).toMatch(/aria-expanded="false"[^>]*aria-controls="retention-details"/)
    expect(html).toMatch(/Learn more<span class="sr-only[^"]*"> about Forget facts after<\/span>/)
    expect(html).toMatch(/id="retention-details"[^>]*hidden/)
    expect(html).toContain("Leave blank to keep facts.")
  })

  it("leaves out Learn more when there is nothing more to say", () => {
    const html = render(SettingRow, {
      props: { id: "cap", copy: { label: "Cap", help: "The most facts." }, control: inputSnippet("cap") },
    }).body
    expect(html).not.toContain("Learn more")
    expect(html).not.toContain("cap-details")
  })

  it("shows the scope chip and the error, and links the error to the control", () => {
    const html = render(SettingRow, {
      props: {
        id: "retention",
        copy,
        scope: "Web app",
        scopeTestId: "applies-to-retention",
        error: "Enter a whole number.",
        control: inputSnippet("retention"),
      },
    }).body
    expect(html).toContain('data-testid="applies-to-retention"')
    expect(html).toContain("Web app")
    expect(html).toMatch(/id="retention-error"[^>]*>Enter a whole number\./)
    expect(html).toContain('aria-describedby="retention-help retention-error"')
  })
})
