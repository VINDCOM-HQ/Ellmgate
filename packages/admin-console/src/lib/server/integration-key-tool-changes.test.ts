import { afterAll, beforeEach, expect, mock, test } from "bun:test"
import type { AuthContext } from "./auth"

const writes: Array<Record<string, unknown>> = []
const audits: Array<Record<string, unknown>> = []
let savedEntries: Array<Record<string, unknown>> = []
let refuseWrite = false
let refuseAudit = false
mock.module("./gateway-mcp-tool-allowlist-store", () => ({
  listGatewayMcpToolAllowlistEntriesForAdmin: async () => ({ ok: true, entries: savedEntries }),
  deleteGatewayMcpToolAllowlistEntryForAdmin: async (input: Record<string, unknown>) => { writes.push(input); return { ok: true, deleted: true } },
  upsertGatewayMcpToolAllowlistEntry: async (input: Record<string, unknown>) => {
    writes.push(input)
    return refuseWrite ? { ok: false, reasonCode: "write_failed" } : { ok: true, entry: { id: "rule", capabilityKind: input.capabilityKind, capabilityNameNormalised: input.capabilityName, isAllowed: input.isAllowed, enabled: true } }
  },
}))
mock.module("./console-change", () => ({
  recordConsoleChangeAtomically: async (_auth: unknown, _request: unknown, _status: number, change: Record<string, unknown>) => {
    if (refuseAudit) throw new Error("audit unavailable")
    audits.push(change)
  },
}))
const { applyIntegrationKeyToolChanges, integrationKeyToolChanges } = await import("./integration-key-tool-changes")
const auth = { tenantId: "deployment", userId: "admin" } as AuthContext
const request = new Request("https://console.invalid/api/v1/integration-access-keys/key", { method: "PATCH" })
const block = { capabilityKind: "client_function" as const, capabilityName: "write", isAllowed: false }
beforeEach(() => { writes.length = 0; audits.length = 0; refuseWrite = false; refuseAudit = false; savedEntries = [] })
afterAll(() => mock.restore())

test("saves a direct persistent block and audits the explicit policy resource", async () => {
  await applyIntegrationKeyToolChanges(auth, request, "key", [block])
  expect(writes).toEqual([{ tenantId: "deployment", integrationAccessKeyId: "key", ...block, enabled: true }])
  expect(audits[0]?.resource).toBe("gateway-mcp-tool-allowlists")
  expect(audits[0]?.after).toMatchObject({ isAllowed: false, enabled: true })
})
test("empty drafts cause no policy writes", async () => {
  await applyIntegrationKeyToolChanges(auth, request, "key", [])
  expect(writes).toEqual([])
})
test("write and audit failures propagate to abort the enclosing settings transaction", async () => {
  refuseWrite = true
  await expect(applyIntegrationKeyToolChanges(auth, request, "key", [block])).rejects.toThrow()
  expect(audits).toEqual([])
  refuseWrite = false
  refuseAudit = true
  await expect(applyIntegrationKeyToolChanges(auth, request, "key", [block])).rejects.toThrow("audit unavailable")
})
test("rejects duplicate and unbounded draft submissions", () => {
  expect(integrationKeyToolChanges.safeParse([block, block]).success).toBe(false)
  expect(integrationKeyToolChanges.safeParse(Array.from({ length: 257 }, (_, index) => ({ ...block, capabilityName: `tool_${index}` }))).success).toBe(false)
})

test("unblock deletes only the saved client block and audits it", async () => {
  savedEntries = [{ id: "rule", capabilityKind: "client_function", capabilityNameNormalised: "write", isAllowed: false, enabled: true }]
  await applyIntegrationKeyToolChanges(auth, request, "key", [{ ...block, isAllowed: true }])
  expect(writes).toEqual([{ tenantId: "deployment", entryId: "rule" }])
  expect(audits[0]?.action).toBe("gateway-mcp-tool-allowlists.delete")
  expect(audits[0]?.after).toBeNull()
})
