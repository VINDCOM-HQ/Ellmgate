import type { SQL } from "drizzle-orm"
import type { AuditTrailConsoleModule } from "@vindcom/platform-core/enterprise-contracts/audit-trail"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const auditTrailLoader = createCachedEnterpriseLoader<AuditTrailConsoleModule<SQL>>("audit-trail", async () => {
  const mod = await import("@vindcom/admin-console-enterprise/audit-trail")
  return mod.auditTrailConsole
})

export async function loadAuditTrail(): Promise<AuditTrailConsoleModule<SQL>> {
  return auditTrailLoader.load()
}
