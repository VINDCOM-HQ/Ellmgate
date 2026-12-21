import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import { canManageIntegrationKeys, integrationKeyActions } from "#lib/integration-access-key-filters.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/integration-access-keys"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
mock.module("#lib/dialogs.svelte.ts", () => ({ confirmDialog: async () => false }))

const { default: IntegrationKeysPage } = await import("./+page.svelte")

function pageFor(permissionFlags: Readonly<Record<string, boolean>>): string {
  appPage.data = { permissionFlags, licenseFeatureAccess: {} }
  return render(IntegrationKeysPage, {
    props: {
      data: {
        gatewayBaseUrl: "https://gateway.example.test",
        activatableMcpServers: [],
        selectableModels: [],
        canaryTokensLicensed: false,
      },
    },
  }).body
}

describe("integration key lifecycle in the console", () => {
  it("offers Create key only to manage_ai, not to an AI configuration reader", () => {
    expect(canManageIntegrationKeys({ manage_ai: true })).toBe(true)
    expect(canManageIntegrationKeys({ view_configuration: true })).toBe(false)
    expect(pageFor({ manage_ai: true })).toContain('href="/integration-access-keys/new"')
    expect(pageFor({ view_configuration: true })).not.toContain("Create key")
  })

  it("lets manage_ai edit, rotate and revoke an active key", () => {
    expect(integrationKeyActions("active", true)).toEqual({ create: true, edit: true, rotate: true, revoke: true })
  })

  it("offers no update, rotation or revocation for a revoked key", () => {
    expect(integrationKeyActions("revoked", true)).toEqual({ create: true, edit: false, rotate: false, revoke: false })
  })

  it("keeps an expired key editable and revocable but never rotatable", () => {
    expect(integrationKeyActions("expired", true)).toEqual({ create: true, edit: true, rotate: false, revoke: true })
  })

  it("offers no lifecycle action without manage_ai", () => {
    for (const status of ["active", "expired", "revoked"] as const) {
      expect(integrationKeyActions(status, false)).toEqual({ create: false, edit: false, rotate: false, revoke: false })
    }
  })
})
