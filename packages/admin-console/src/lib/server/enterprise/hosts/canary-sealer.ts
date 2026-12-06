import { z } from "zod"
import type { CanarySealer } from "@vindcom/platform-core/enterprise-contracts/security-policies"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"

const SealedCanary = z.strictObject({ token: z.string().regex(/^egc_[a-z2-7]{26}$/) })

export function createCanarySealer(): CanarySealer {
  return {
    seal: (tenantId, token) => encryptTenantField(SealedCanary.parse({ token }), tenantId, "canary_token.token"),
    open: async (tenantId, sealed) =>
      SealedCanary.parse(await readTenantField(sealed, tenantId, {}, "canary_token.token")).token,
  }
}
