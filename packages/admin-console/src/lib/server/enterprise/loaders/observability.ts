import type { SiemExportEngineModule } from "@vindcom/platform-core/enterprise-contracts/observability"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export type { SiemExportEngineModule }

const siemEngineLoader = createCachedEnterpriseLoader<SiemExportEngineModule>(
  "siem-export-engine",
  () => import("@vindcom/enterprise-core-ee/observability/siem-export-engine"),
)

export async function loadSiemExportEngine(): Promise<SiemExportEngineModule> {
  return siemEngineLoader.load()
}
