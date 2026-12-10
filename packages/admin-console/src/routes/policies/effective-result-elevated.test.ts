import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: EffectiveResultPanel } = await import("./EffectiveResultPanel.svelte")

const base = { policies: [], roles: [], users: [] }

describe("Effective result: elevated execution", () => {
  it("adds an elevated execution row and a device picker for people who can read it", () => {
    const html = render(EffectiveResultPanel, { props: { ...base, permissionFlags: { view_configuration: true } } }).body
    expect(html).toContain('aria-label="Effective result device"')
    expect(html).toContain("Choose a device")
    expect(html).toMatch(/data-effective-row="elevated_execution"[\s\S]*?Choose a person and a device/)
    expect(html).toContain('href="/elevated-execution"')
  })

  it("shows the row to Manage security as well", () => {
    const html = render(EffectiveResultPanel, { props: { ...base, permissionFlags: { manage_security: true } } }).body
    expect(html).toContain('data-effective-row="elevated_execution"')
  })

  it("leaves the row and the device picker out for people who cannot read elevated execution", () => {
    const html = render(EffectiveResultPanel, { props: { ...base, permissionFlags: { manage_models: true } } }).body
    expect(html).not.toContain('data-effective-row="elevated_execution"')
    expect(html).not.toContain('aria-label="Effective result device"')
    const without = render(EffectiveResultPanel, { props: base }).body
    expect(without).not.toContain('data-effective-row="elevated_execution"')
  })

  it("leaves the row out of the WebUI and integrations view, where nothing runs elevated", () => {
    const html = render(EffectiveResultPanel, {
      props: { ...base, surface: "gateway", permissionFlags: { manage_security: true } },
    }).body
    expect(html).not.toContain('data-effective-row="elevated_execution"')
    expect(html).not.toContain('aria-label="Effective result device"')
  })
})
