import type { EnterpriseScannerSuite } from "@vindcom/platform-core/enterprise-contracts/scanner-suite"
import { EnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export type { EnterpriseScannerSuite }

const scannerLoader = createCachedEnterpriseLoader<EnterpriseScannerSuite>("scanner-suite", async () => {
  const mod = await import("@vindcom/enterprise-core-ee/security/scanner-suite")
  return mod.EnterpriseScanners
})

export async function loadEnterpriseScanners(): Promise<EnterpriseScannerSuite> {
  return scannerLoader.load()
}

export function getLoadedEnterpriseScanners(): EnterpriseScannerSuite {
  const suite = scannerLoader.peek()
  if (!suite) throw new EnterpriseEditionRequired()
  return suite
}

export function enterpriseScannersLoaded(): boolean {
  return scannerLoader.peek() !== null
}
