import { describe, expect, it } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()
const { default: Form } = await import("#lib/components/integration-access-keys/IntegrationKeyForm.svelte")

function editor(editing: boolean, enabled: boolean, restricted: boolean) {
  const noop = () => {}
  const key = {
    id: "fixture", label: "Fixture", assignedUserId: null, assignedUser: null, roleIds: ["role"],
    allowedModelIds: [], ipAllowlist: [], expiresAt: null, revoked: false, rateLimitRpm: null,
    createdByEmail: null, createdAt: "2026-01-01T00:00:00Z",
  }
  return render(Form, { props: {
    editingKey: editing ? key : null, toolRuleChanges: [], initialSection: "tools", serviceAccounts: [],
    formError: "", users: [], roles: [], saving: false, selectableModelCount: 0, activatableMcpServers: [],
    modelsForSelectedRoles: [], orphanedModelIds: [], modelSelectionIncomplete: false, formLabel: key.label,
    formAssignedUserId: "", formRoleIds: key.roleIds, formAllowedModelIds: [], modelAccess: "all",
    formIpAllowlist: "", formExpiresHours: null, expiryChanged: false, formRateLimit: null,
    formSelfRotation: false, formRotationHours: null, formMcpServerNames: [], formAllowClientTools: enabled,
    executionRules: restricted ? [{ tool: "dispatch", path: "job.argv", operation: "program", value: "runner" }] : [], canaryTokensLicensed: false,
    formPlantCanaryTokens: true, toggleRole: noop, toggleModel: noop, toggleMcpServer: noop,
    resetForm: noop, saveKey: noop,
  } }).body
}

describe("integration key client execution", () => {
  it("renders opt-in restrictions next to tool controls and preserves explicit Save and Cancel", () => {
    const create = editor(false, true, false)
    expect(create).toContain("Block matching calls only")
    expect(create).toContain("Create key")
    const edit = editor(true, true, true)
    expect(edit).toContain("Specific program")
    expect(edit).toContain('aria-describedby="ik-execution-help"')
    expect(edit).toContain("Save changes")
    for (const page of [create, edit]) {
      expect(page).toContain("Cancel")
      expect(page).toContain("Add execution rule")
    }
    expect(edit).toContain("dispatch")
    expect(edit).toContain("job.argv")
    expect(edit).toContain("Remove rule 1")
    expect(editor(true, false, true)).toContain("runner")
    expect(create).not.toContain("OpenCode")
  })
})
