import { describe, expect, it } from "bun:test"
import { createRawSnippet } from "svelte"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: SettingsNotice } = await import("./SettingsNotice.svelte")

function text(value: string) {
  return createRawSnippet(() => ({ render: () => `<span>${value}</span>` }))
}

describe("SettingsNotice", () => {
  it("draws a rounded, tinted alert box with an icon around readable text", () => {
    const html = render(SettingsNotice, {
      props: { tone: "warning", role: "status", testId: "rotate-warning", children: text("Rotate on your crypto period.") },
    }).body
    expect(html).toMatch(/class="alert alert-warning settings-notice[^"]*"/)
    expect(html).toContain('data-tone="warning"')
    expect(html).toContain('role="status"')
    expect(html).toContain('data-testid="rotate-warning"')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toMatch(/settings-notice-body[^>]*><span>Rotate on your crypto period\.<\/span>/)
  })

  it("uses the error and success alert tones", () => {
    expect(render(SettingsNotice, { props: { tone: "error", children: text("Failed.") } }).body).toContain("alert alert-error")
    expect(render(SettingsNotice, { props: { tone: "success", children: text("Sent.") } }).body).toContain("alert alert-success")
  })
})
