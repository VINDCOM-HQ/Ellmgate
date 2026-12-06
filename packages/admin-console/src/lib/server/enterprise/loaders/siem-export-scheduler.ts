import type { SiemExportSchedulerModule } from "@vindcom/platform-core/enterprise-contracts/siem-export-scheduler"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

const schedulerLoader = createCachedEnterpriseLoader<SiemExportSchedulerModule>("siem-export-scheduler", async () => {
  const mod = await import("@vindcom/admin-console-enterprise/siem-export-scheduler")
  return mod.siemExportScheduler
})

export async function loadSiemExportScheduler(): Promise<SiemExportSchedulerModule> {
  return schedulerLoader.load()
}
