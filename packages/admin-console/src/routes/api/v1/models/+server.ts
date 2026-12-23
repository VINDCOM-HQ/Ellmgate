import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { mergeProviderConfigUpdate } from "#lib/provider-auth.ts"
import { validateProviderConfig } from "#lib/server/llm-config-validator.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { assertModelWriteAllowed } from "#lib/server/license-models-guard.ts"
import { EditionLimitGuard } from "#lib/server/edition-limit-guard.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { LlmConfig, ModelTypeSchema, inferModelTypeFromModelId } from "@vindcom/platform-core/schemas/llm-config"
import { ModelPricing } from "@vindcom/platform-core/schemas/model-pricing"
import { readModelsDevCatalog } from "#lib/server/models-dev.ts"
import { catalogueRatesFrom, resolveRatesFromCatalogue } from "#lib/server/usage-pricing.ts"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const createModelSchema = z.strictObject({
  providerId: z.string().min(1).max(128),
  modelId: z.string().min(1).max(255),
  modelType: ModelTypeSchema.optional(),
  enabled: z.boolean().default(true),
  providerConfig: LlmConfig.ProviderConfigInput.default({}),
  allowedRoleIds: z.array(z.string().uuid()).default([]),
  pricing: ModelPricing.OverrideInput.nullable().optional(),
  modelOptions: LlmConfig.ModelOptionsInput.default({}),
})

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const models = await db().select().from(llmConfigTable).where(eq(llmConfigTable.tenantId, auth.tenantId))
    const catalogue = await readModelsDevCatalog()
    const masked = await Promise.all(
      models.map(async (m) => {
        const providerConfig = await readTenantField<Record<string, unknown>>(
          m.providerConfigEnc,
          auth.tenantId,
          {},
          "llm_config.provider_config",
        )
        const { providerConfigEnc: _enc, ...rest } = m
        const effectivePricing = resolveRatesFromCatalogue(
          m.pricing,
          catalogueRatesFrom(catalogue, m.providerId, m.modelId),
        )
        return { ...rest, providerConfig: LlmConfig.maskProviderConfig(providerConfig), effectivePricing }
      }),
    )
    return Response.json({ data: masked })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, createModelSchema)
    return await createdOnce("models", request, auth, body, async () => {
      const providerConfig = mergeProviderConfigUpdate({}, body.providerConfig)
      validateProviderConfig(providerConfig, body.providerId)
      const license = await getEffectiveLicenseContext(auth.tenantId)
      await assertModelWriteAllowed(license, auth.tenantId, {
        enabled: body.enabled,
        providerConfig,
        pricing: body.pricing,
        modelOptions: body.modelOptions,
        isUpdate: false,
      })

      const providerConfigEnc =
        Object.keys(providerConfig).length > 0
          ? await encryptTenantField(providerConfig, auth.tenantId, "llm_config.provider_config")
          : null

      const model = await db().transaction(async (tx) => {
        await EditionLimitGuard.assertCanAdd(tx, auth.tenantId, "models", [body.modelId])
        const [inserted] = await tx
          .insert(llmConfigTable)
          .values({
            tenantId: auth.tenantId,
            providerId: body.providerId,
            modelId: body.modelId,
            modelType: body.modelType ?? inferModelTypeFromModelId(body.modelId),
            enabled: body.enabled,
            providerConfigEnc,
            allowedRoleIds: body.allowedRoleIds,
            pricing: body.pricing ?? null,
            modelOptions: body.modelOptions,
          })
          .returning()
        return inserted
      })

      await recordConsoleChange(auth, request, 201, { resourceId: model.id, before: null, after: model })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "models")
      const decrypted = await readTenantField<Record<string, unknown>>(
        model.providerConfigEnc,
        auth.tenantId,
        {},
        "llm_config.provider_config",
      )
      const { providerConfigEnc: _enc, ...modelRest } = model
      return createdResponse(request, model.id, {
        data: { ...modelRest, providerConfig: LlmConfig.maskProviderConfig(decrypted) },
      })
    })
  } catch (e) {
    return handleError(e)
  }
}
