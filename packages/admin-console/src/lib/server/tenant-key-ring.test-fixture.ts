import { TenantDataKeyUnavailableError, type TenantKeyRing } from "./tenant-dek"

export function staticTenantKeyRing(keys: Readonly<Record<number, string>>, activeVersion: number = 1): TenantKeyRing {
  const keyFor = (version: number): string => {
    const dekHex = keys[version]
    if (!dekHex) throw new TenantDataKeyUnavailableError("missing")
    return dekHex
  }
  return {
    active: async () => ({ version: activeVersion, dekHex: keyFor(activeVersion) }),
    forVersion: async (_tenantId, version) => keyFor(version),
  }
}
