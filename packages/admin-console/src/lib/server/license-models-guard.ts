import { assertAdvancedModelConfigAllowed } from "#lib/server/license-guard-pure.ts"
import type { License } from "@vindcom/platform-core/schemas/license"

export { usesAdvancedModelConfig } from "#lib/server/license-guard-pure.ts"

export async function assertModelWriteAllowed(
  ctx: { features: License.Features },
  _tenantId: string,
  params: {
    enabled: boolean
    providerConfig: Record<string, unknown>
    pricing: unknown
    modelOptions: Record<string, unknown>
    isUpdate: boolean
    existingEnabled?: boolean
  },
): Promise<void> {
  assertAdvancedModelConfigAllowed(ctx, {
    providerConfig: params.providerConfig,
    pricing: params.pricing,
    modelOptions: params.modelOptions,
  })
}
