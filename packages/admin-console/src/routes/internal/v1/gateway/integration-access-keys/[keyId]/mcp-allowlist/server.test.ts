import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const routeSrc = readFileSync(join((import.meta as ImportMeta & { dir: string }).dir, "+server.ts"), "utf8")

describe("GET internal gateway mcp-allowlist read bridge", () => {
  it("is server-only read bridge with tenant + key scoping and no editor/payloads", () => {
    expect(routeSrc).toContain("requireGatewayService")
    expect(routeSrc).toContain("gatewayDeploymentTenantId")
    expect(routeSrc).toContain("listGatewayMcpToolAllowlistEntries")
    expect(routeSrc).toContain("allowlistEntriesForHelper")
    expect(routeSrc).toContain("integrationAccessKeyId: keyId")
    expect(routeSrc).toContain("UUID_RE")
    expect(routeSrc).toContain('validationError("keyId", "Must be a UUID")')
    expect(routeSrc).toContain('"not_found"')
    expect(routeSrc).toContain('internalData("gateway.integrationKeys.mcpAllowlist"')
    expect(routeSrc).toContain("policyVersion")
    expect(routeSrc).toContain("empty")
    expect(routeSrc).not.toContain("clientSuppliedTenantId")
    expect(routeSrc).not.toContain("clientSuppliedUserId")
    expect(routeSrc).not.toContain("clientSuppliedAllowlistAuthority")
    expect(routeSrc).not.toContain("tool_args")
    expect(routeSrc).not.toContain("tool_results")
    expect(routeSrc).not.toContain("prompt")
    expect(routeSrc).not.toContain("credential")
    expect(routeSrc).not.toMatch(/\bINSERT\b/)
    expect(routeSrc).not.toMatch(/\bUPDATE\b/)
    expect(routeSrc).not.toMatch(/\bDELETE\b/)
    expect(routeSrc).not.toContain("POST")
  })
})
