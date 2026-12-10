import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const { default: PolicyControlsPanel } = await import("./PolicyControlsPanel.svelte")
const { default: PolicyControlCard } = await import("./PolicyControlCard.svelte")
const { default: PolicyOnBlockField } = await import("./PolicyOnBlockField.svelte")
const { default: EffectiveResultPanel } = await import("./EffectiveResultPanel.svelte")

const noop = () => {}

describe("Organisation controls panel", () => {
  it("offers every control grouped by Execution, Files, Network and System when none is chosen", () => {
    const html = render(PolicyControlsPanel, { props: { controls: [], onchange: noop } }).body
    expect(html).toContain("Organisation controls")
    expect(html).toContain("No organisation controls on this policy.")
    for (const group of ["Execution", "Files", "Network", "System"]) expect(html).toContain(`label="${group}"`)
    for (const control of PolicyCapabilities.CONTROLS) expect(html).toContain(`value="${control.id}"`)
    expect(html).toContain("never turn the OS sandbox on")
  })

  it("shows chosen controls as cards, leaves them out of the add list and warns about redundancy", () => {
    const controls = [PolicyCapabilities.newControl("maximum_restriction"), PolicyCapabilities.newControl("no_delete")]
    const html = render(PolicyControlsPanel, { props: { controls, onchange: noop } }).body
    expect(html).toContain('data-control="maximum_restriction"')
    expect(html).toContain('data-control="no_delete"')
    expect(html).not.toContain('value="no_delete"')
    expect(html).toContain("No file deletion is already covered by Maximum restriction")
  })
})

describe("Organisation control card", () => {
  it("shows the label, version badge, remove button and a collapsed description from the contract", () => {
    const control = PolicyCapabilities.newControl("read_only")
    const html = render(PolicyControlCard, { props: { control, onremove: noop, onparam: noop } }).body
    const entry = PolicyCapabilities.controlOf("read_only")
    expect(html).toContain(entry?.label ?? "")
    expect(html).toContain(">v2<")
    expect(html).toContain('aria-label="Remove Read-Only"')
    expect(html).toContain("<details")
    expect(html).not.toContain("<details open")
    for (const line of entry?.covers ?? []) expect(html).toContain(line.replaceAll("&", "&amp;").slice(0, 40))
  })

  it("edits sensitive file groups and flags an empty choice", () => {
    const control = { ...PolicyCapabilities.newControl("protect_sensitive_files"), params: { groups: ["env"] } }
    const html = render(PolicyControlCard, { props: { control, onremove: noop, onparam: noop } }).body
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain("*.env")
    const empty = render(PolicyControlCard, {
      props: { control: { ...control, params: {} }, onremove: noop, onparam: noop },
    }).body
    expect(empty).toContain("Choose at least one file group.")
  })

  it("explains bundles and the closure rule, and offers trusted programs as the admin's responsibility", () => {
    const control = PolicyCapabilities.newControl("maximum_restriction")
    const html = render(PolicyControlCard, { props: { control, onremove: noop, onparam: noop } }).body
    expect(html).toContain("Includes: No file deletion")
    expect(html).toContain("denied, never asked")
    expect(html).toContain("Add trusted program")
    expect(html).toMatch(/administrator(&#39;|')s responsibility/)
  })
})

describe("When this policy blocks an action", () => {
  it("offers use default, end the turn and let it continue, naming the deployment default", () => {
    const html = render(PolicyOnBlockField, {
      props: { value: "inherit", deploymentDefault: "end_turn", onchange: noop },
    }).body
    expect(html).toContain("When this policy blocks an action")
    expect(html).toContain("Use the default")
    expect(html).toContain("End the turn")
    expect(html).toContain("Let it continue")
    expect(html).toMatch(/value="inherit"[^>]*checked/)
  })
})

describe("Effective result", () => {
  it("lists allow, ask or deny with the deciding layer for the chosen role", () => {
    const policies = [
      {
        name: "Guard",
        enabled: true,
        roleIds: [],
        userIds: [],
        priority: 0,
        rules: [{ permission: "capability:network_outbound", pattern: "*", action: "ask" }],
        controls: [PolicyCapabilities.newControl("no_delete")],
        onBlock: "inherit",
      },
    ]
    const html = render(EffectiveResultPanel, { props: { policies, roles: [], users: [] } }).body
    expect(html).toContain("Effective result")
    expect(html).toMatch(/data-effective-row="file_delete"[\s\S]*?Deny[\s\S]*?No file deletion control · Guard/)
    expect(html).toMatch(/data-effective-row="network_outbound"[\s\S]*?Ask[\s\S]*?Custom rule · Guard/)
    expect(html).toMatch(/data-effective-row="git_destructive"[\s\S]*?Allow[\s\S]*?engine default/)
  })
})

describe("Where controls and the effective result apply", () => {
  const guard = {
    name: "Guard",
    enabled: true,
    roleIds: [],
    userIds: [],
    priority: 0,
    rules: [],
    controls: [PolicyCapabilities.newControl("block_network"), PolicyCapabilities.newControl("no_delete")],
    onBlock: "inherit",
  }

  it("labels each control card with the apps it applies to", () => {
    const engineOnly = render(PolicyControlCard, {
      props: { control: PolicyCapabilities.newControl("no_shell"), onremove: noop, onparam: noop },
    }).body
    expect(engineOnly).toMatch(/data-scope[^>]*>Applies to: Desktop, TUI, VS Code</)
    const everywhere = render(PolicyControlCard, {
      props: { control: PolicyCapabilities.newControl("read_only"), onremove: noop, onparam: noop },
    }).body
    expect(everywhere).toMatch(/data-scope[^>]*>Applies to: all apps</)
  })

  it("names the controls that also apply in the WebUI and integrations, and puts the scope on each option", () => {
    const html = render(PolicyControlsPanel, { props: { controls: [], onchange: noop } }).body
    expect(html).toContain("Read-Only, No network and Maximum restriction also apply in WebUI and integrations.")
    expect(html).toMatch(/value="no_shell"[^>]*title="[^"]*Applies to: Desktop, TUI, VS Code"/)
    expect(html).toMatch(/value="block_network"[^>]*title="[^"]*Applies to: all apps"/)
  })

  it("offers a surface switch and keeps the engine view by default", () => {
    const html = render(EffectiveResultPanel, { props: { policies: [guard], roles: [], users: [] } }).body
    expect(html).toMatch(/aria-pressed="true"[^>]*>Desktop, TUI, VS Code</)
    expect(html).toMatch(/aria-pressed="false"[^>]*>WebUI and integrations</)
    expect(html).toContain('data-effective-row="file_delete"')
    expect(html).not.toContain('data-gateway-row="web_fetch"')
  })

  it("lists the gateway tools with the deciding layer on the WebUI and integrations view", () => {
    const html = render(EffectiveResultPanel, {
      props: { policies: [guard], roles: [], users: [], surface: "gateway" },
    }).body
    expect(html).toMatch(/aria-pressed="true"[^>]*>WebUI and integrations</)
    expect(html).toMatch(/data-gateway-row="web_fetch"[\s\S]*?Deny[\s\S]*?No network control · Guard/)
    expect(html).toMatch(/data-gateway-row="mcp_change"[\s\S]*?Ask every time[\s\S]*?gateway default/)
    expect(html).not.toContain('data-effective-row="file_delete"')
    expect(html).toContain("not listed here")
  })
})

const { default: PolicyOrderHandle } = await import("./PolicyOrderHandle.svelte")

describe("Policy order handle", () => {
  it("offers a keyboard handle and move buttons, disabling the move past either end", () => {
    const top = render(PolicyOrderHandle, { props: { name: "Guard", position: 0, total: 3, onmove: noop } }).body
    expect(top).toContain('aria-label="Reorder Guard: position 1 of 3. Use the arrow keys to move it."')
    expect(top).toContain('tabindex="0"')
    expect(top).toMatch(/aria-label="Move Guard up"[^>]*disabled/)
    expect(top).not.toMatch(/aria-label="Move Guard down"[^>]*disabled/)
    const bottom = render(PolicyOrderHandle, { props: { name: "Guard", position: 2, total: 3, onmove: noop } }).body
    expect(bottom).toMatch(/aria-label="Move Guard down"[^>]*disabled/)
    const busy = render(PolicyOrderHandle, { props: { name: "Guard", position: 1, total: 3, busy: true, onmove: noop } }).body
    expect(busy.match(/disabled/g)?.length).toBe(2)
  })
})
