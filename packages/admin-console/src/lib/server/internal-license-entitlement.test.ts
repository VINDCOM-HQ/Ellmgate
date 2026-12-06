import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const dir = (import.meta as ImportMeta & { dir: string }).dir

describe("internal licence entitlement routes", () => {
  it("shares one broker helper between Gateway and HiveMind routes", () => {
    const helper = readFileSync(join(dir, "internal-license-entitlement.ts"), "utf8")
    expect(helper).toContain("getEffectiveLicense")
    expect(helper).toContain("getEntitlementTokenForGateway")
    expect(helper).not.toContain("requireGatewayService")
    expect(helper).not.toContain("requireHiveMindService")
  })

  it("keeps Gateway licence auth on GATEWAY_TO_CONSOLE_TOKEN and the original wire fields", () => {
    const gateway = readFileSync(join(dir, "../../routes/internal/v1/gateway/license/+server.ts"), "utf8")
    expect(gateway).toContain("requireGatewayService")
    expect(gateway).toContain("loadInternalLicenseEntitlement")
    expect(gateway).toContain("enforced:")
    expect(gateway).not.toContain("requireHiveMindService")
  })

  it("authorises the HiveMind entitlement route only with the HiveMind service token", () => {
    const hivemind = readFileSync(join(dir, "../../routes/internal/v1/hivemind/entitlement/+server.ts"), "utf8")
    expect(hivemind).toContain("requireHiveMindService")
    expect(hivemind).toContain("loadInternalLicenseEntitlement")
    expect(hivemind).toContain('internalData("hivemind.entitlement"')
    expect(hivemind).not.toContain("requireGatewayService")
    expect(hivemind).not.toContain("tenantApiKey")
    expect(hivemind).not.toContain("resolveGatewayTenantId")
  })
})
