import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const dir = (import.meta as ImportMeta & { dir: string }).dir

describe("internal licence entitlement routes", () => {
  it("keeps the broker helper free of caller authentication", () => {
    const helper = readFileSync(join(dir, "internal-license-entitlement.ts"), "utf8")
    expect(helper).toContain("getEffectiveLicense")
    expect(helper).toContain("getEntitlementTokenForGateway")
    expect(helper).not.toContain("requireGatewayService")
  })

  it("keeps Gateway licence auth on GATEWAY_TO_CONSOLE_TOKEN and the original wire fields", () => {
    const gateway = readFileSync(join(dir, "../../routes/internal/v1/gateway/license/+server.ts"), "utf8")
    expect(gateway).toContain("requireGatewayService")
    expect(gateway).toContain("loadInternalLicenseEntitlement")
    expect(gateway).toContain("enforced:")
  })
})
