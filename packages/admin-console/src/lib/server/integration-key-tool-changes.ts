import { z } from "zod"
import type { AuthContext } from "./auth"
import { recordConsoleChangeAtomically } from "./console-change"
import { deleteGatewayMcpToolAllowlistEntryForAdmin, listGatewayMcpToolAllowlistEntriesForAdmin, upsertGatewayMcpToolAllowlistEntry } from "./gateway-mcp-tool-allowlist-store"
import { gatewayStoreRefusal } from "./gateway-store-refusal"

export const integrationKeyToolChanges = z.array(z.object({
  capabilityKind: z.enum(["client_function", "mcp_tool", "function_tool"]),
  capabilityName: z.string().min(1).max(128),
  isAllowed: z.boolean(),
}).strict()).max(256).refine((entries) => new Set(entries.map((entry) => `${entry.capabilityKind}:${entry.capabilityName}`)).size === entries.length, "Duplicate tool rules")

export async function applyIntegrationKeyToolChanges(auth: AuthContext, request: Request, keyId: string, changes: z.infer<typeof integrationKeyToolChanges>) {
  if (!changes.length) return
  const prior = await listGatewayMcpToolAllowlistEntriesForAdmin({ tenantId: auth.tenantId, integrationAccessKeyId: keyId })
  if (!prior.ok) throw gatewayStoreRefusal(prior.reasonCode)
  for (const change of changes) {
    const existing = prior.entries.find((entry) => entry.capabilityKind === change.capabilityKind && entry.capabilityNameNormalised === change.capabilityName)
    if (change.capabilityKind === "client_function" && change.isAllowed) {
      if (!existing) continue
      const result = await deleteGatewayMcpToolAllowlistEntryForAdmin({ tenantId: auth.tenantId, entryId: existing.id })
      if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
      await recordConsoleChangeAtomically(auth, request, 200, {
        resource: "gateway-mcp-tool-allowlists",
        action: "gateway-mcp-tool-allowlists.delete",
        resourceId: existing.id,
        before: existing,
        after: null,
      })
      continue
    }
    const result = await upsertGatewayMcpToolAllowlistEntry({ tenantId: auth.tenantId, integrationAccessKeyId: keyId, ...change, enabled: true })
    if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
    await recordConsoleChangeAtomically(auth, request, 200, {
      resource: "gateway-mcp-tool-allowlists",
      action: "gateway-mcp-tool-allowlists.update",
      resourceId: result.entry.id,
      before: prior.entries.find((entry) => entry.id === result.entry.id) ?? null,
      after: result.entry,
    })
  }
}
