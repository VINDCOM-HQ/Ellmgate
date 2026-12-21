import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../../test-support/svelte-ssr.ts"
import type { FleetAgentRow } from "#lib/agent-fleet-view.ts"
import { EMPTY_FLEET_USAGE } from "#lib/agent-fleet-usage.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown> } = { data: {} }
mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ goto: async () => {} }))

const { default: AgentFleetTable } = await import("./AgentFleetTable.svelte")
const { default: AgentDetailPage } = await import("../../../routes/agents/[id]/+page.svelte")

const DEVICE = "d1000000-0000-4000-8000-000000000001"
const USER = "b1000000-0000-4000-8000-000000000001"
const SHORTCUT = `/elevated-execution/new?device=${DEVICE}&amp;person=${USER}`

const row: FleetAgentRow = {
  id: "a1000000-0000-4000-8000-000000000001",
  userId: USER,
  enrollmentActivationId: DEVICE,
  userEmail: "avery@corp.example",
  userDisplayName: "Avery Admin",
  hostname: "build-01",
  machineUpn: null,
  agentVersion: "1.4.0",
  engineVersion: "1.4.0",
  configStatus: null,
  configContract: null,
  updateStatus: "up_to_date",
  agentType: "tui",
  sessionCount: 0,
  uptimeSeconds: 60,
  upnMismatch: false,
  lastHeartbeatAt: null,
  revokedAt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  integrationKeyId: null,
  integrationLabel: null,
}

function table(agents: readonly FleetAgentRow[], permissionFlags: Record<string, boolean>): string {
  const noop = () => {}
  return render(AgentFleetTable, {
    props: {
      agents,
      totalCount: agents.length,
      loading: false,
      usage: EMPTY_FLEET_USAGE,
      nowMs: Date.parse("2026-12-10T00:00:00.000Z"),
      permissionFlags,
      onclear: noop,
      onrevoke: noop,
      onrestore: noop,
      oncleanup: noop,
    },
  }).body
}

describe("Agent fleet row actions: Allow elevated execution", () => {
  it("offers the row actions menu to Manage security for an enrolled device", () => {
    expect(table([row], { manage_security: true })).toContain('aria-label="More actions for build-01"')
  })

  it("is hidden without Manage security", () => {
    expect(table([row], { view_configuration: true, manage_devices: true })).not.toContain("More actions for build-01")
  })

  it("is hidden for a registration without an enrolled device", () => {
    expect(table([{ ...row, enrollmentActivationId: null }], { manage_security: true })).not.toContain(
      "More actions for build-01",
    )
  })
})

describe("Agent detail: Allow elevated execution", () => {
  const agent = {
    ...row,
    requiredContract: 3,
    supportedContract: 3,
    consoleVersion: "1.4.0",
    consoleSignals: [],
    heartbeatStatus: "offline",
  }

  function detail(permissionFlags: Record<string, boolean>): string {
    appPage.data = { permissionFlags }
    return render(AgentDetailPage, { props: { data: { agent, permissionFlags } } }).body
  }

  it("links to the elevated execution page with the device and person preselected", () => {
    const html = detail({ manage_security: true })
    expect(html).toContain('data-testid="agent-elevated-shortcut"')
    expect(html).toContain(`href="${SHORTCUT}"`)
    expect(html).toContain("Allow elevated execution…")
  })

  it("is hidden without Manage security", () => {
    expect(detail({ view_configuration: true })).not.toContain("agent-elevated-shortcut")
  })
})
