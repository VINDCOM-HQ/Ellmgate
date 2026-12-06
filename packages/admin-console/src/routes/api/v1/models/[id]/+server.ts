import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { UNSUPPORTED_PROVIDER_MESSAGE, validateProviderConfig } from "#lib/server/llm-config-validator.ts"
import { isGatewaySupportedProvider } from "@vindcom/platform-core/security/gateway-providers"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { LlmConfig, ModelTypeSchema, inferModelTypeFromModelId } from "@vindcom/platform-core/schemas/llm-config"
import { ModelPricing } from "@vindcom/platform-core/schemas/model-pricing"
import { encryptTenantField, readTenantField } from "#lib/server/secret-fields.ts"
import { getEffectiveLicenseContext } from "#lib/server/license-features.ts"
import { assertModelWriteAllowed } from "#lib/server/license-models-guard.ts"
import { modelOptionsToStore } from "#lib/server/license-guard-pure.ts"
import { mergeProviderConfigUpdate } from "#lib/provider-auth.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const updateModelSchema = z
  .strictObject({
    providerId: z.string().min(1).max(128),
    modelId: z.string().min(1).max(255),
    modelType: ModelTypeSchema,
    enabled: z.boolean(),
    providerConfig: LlmConfig.ProviderConfigInput,
    allowedRoleIds: z.array(z.string().uuid()),
    pricing: ModelPricing.OverrideInput.nullable().optional(),
    modelOptions: LlmConfig.ModelOptionsInput,
  })
  .partial()

const ModelConfigId = z.string().uuid()

type ModelUpdate = z.infer<typeof updateModelSchema>

function submittedModelOptions(body: ModelUpdate): Record<string, unknown> {
  return body.modelOptions ?? {}
}

function modelOptionsUpdate(
  license: Parameters<typeof modelOptionsToStore>[0],
  stored: unknown,
  body: ModelUpdate,
): { modelOptions?: Record<string, unknown> } {
  if (body.modelOptions === undefined) return {}
  const storedOptions = stored !== null && typeof stored === "object" ? (stored as Record<string, unknown>) : {}
  return { modelOptions: modelOptionsToStore(license, storedOptions, body.modelOptions) }
}

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const configId = parseInput(ModelConfigId, params.id)
    const [model] = await db()
      .select()
      .from(llmConfigTable)
      .where(and(eq(llmConfigTable.id, configId), eq(llmConfigTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!model) {
      return apiErrorResponse({ status: 404, message: "Model config not found" })
    }
    const decryptedConfig = await readTenantField<Record<string, unknown>>(
      model.providerConfigEnc,
      auth.tenantId,
      {},
      "llm_config.provider_config",
    )
    const { providerConfigEnc: _enc, ...modelRest } = model
    return Response.json({ data: { ...modelRest, providerConfig: LlmConfig.maskProviderConfig(decryptedConfig) } })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const configId = parseInput(ModelConfigId, params.id)
    const body = await parseBody(request, updateModelSchema)

    if (body.providerId !== undefined && !isGatewaySupportedProvider(body.providerId)) {
      throw validationError("providerId", UNSUPPORTED_PROVIDER_MESSAGE)
    }

    const { providerConfig: _providerConfig, ...columnUpdates } = body
    const updateData: Record<string, unknown> = { ...columnUpdates }
    let modelOptionsPatch: { modelOptions?: Record<string, unknown> } = {}

    if (body.providerConfig !== undefined) {
      const [existing] = await db()
        .select({
          providerId: llmConfigTable.providerId,
          providerConfigEnc: llmConfigTable.providerConfigEnc,
          enabled: llmConfigTable.enabled,
          pricing: llmConfigTable.pricing,
          modelOptions: llmConfigTable.modelOptions,
        })
        .from(llmConfigTable)
        .where(and(eq(llmConfigTable.id, configId), eq(llmConfigTable.tenantId, auth.tenantId)))
        .limit(1)

      if (existing) {
        const existingConfig = await readTenantField<Record<string, unknown>>(
          existing.providerConfigEnc,
          auth.tenantId,
          {},
          "llm_config.provider_config",
        )
        const mergedConfig = mergeProviderConfigUpdate(existingConfig, body.providerConfig)

        validateProviderConfig(mergedConfig, body.providerId ?? existing.providerId)

        const license = await getEffectiveLicenseContext(auth.tenantId)
        await assertModelWriteAllowed(license, auth.tenantId, {
          enabled: body.enabled ?? existing.enabled,
          providerConfig: mergedConfig,
          pricing: body.pricing ?? existing.pricing,
          modelOptions: submittedModelOptions(body),
          isUpdate: true,
          existingEnabled: existing.enabled,
        })
        modelOptionsPatch = modelOptionsUpdate(license, existing.modelOptions, body)

        updateData.providerConfigEnc =
          Object.keys(mergedConfig).length > 0
            ? await encryptTenantField(mergedConfig, auth.tenantId, "llm_config.provider_config")
            : null
      }
    } else if (
      body.enabled !== undefined ||
      body.pricing !== undefined ||
      body.modelOptions !== undefined ||
      body.providerId !== undefined
    ) {
      const [existing] = await db()
        .select({
          enabled: llmConfigTable.enabled,
          providerConfigEnc: llmConfigTable.providerConfigEnc,
          pricing: llmConfigTable.pricing,
          modelOptions: llmConfigTable.modelOptions,
        })
        .from(llmConfigTable)
        .where(and(eq(llmConfigTable.id, configId), eq(llmConfigTable.tenantId, auth.tenantId)))
        .limit(1)

      if (existing) {
        const existingConfig = await readTenantField<Record<string, unknown>>(
          existing.providerConfigEnc,
          auth.tenantId,
          {},
          "llm_config.provider_config",
        )
        const license = await getEffectiveLicenseContext(auth.tenantId)
        await assertModelWriteAllowed(license, auth.tenantId, {
          enabled: body.enabled ?? existing.enabled,
          providerConfig: existingConfig,
          pricing: body.pricing ?? existing.pricing,
          modelOptions: submittedModelOptions(body),
          isUpdate: true,
          existingEnabled: existing.enabled,
        })
        modelOptionsPatch = modelOptionsUpdate(license, existing.modelOptions, body)
      }
    }

    const [updated] = await db()
      .update(llmConfigTable)
      .set({ ...updateData, ...modelOptionsPatch })
      .where(and(eq(llmConfigTable.id, configId), eq(llmConfigTable.tenantId, auth.tenantId)))
      .returning()

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Model config not found" })
    }

    await auditLog(auth, request, 200)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "models")
    const decrypted = await readTenantField<Record<string, unknown>>(
      updated.providerConfigEnc,
      auth.tenantId,
      {},
      "llm_config.provider_config",
    )
    const { providerConfigEnc: _enc, ...rest } = updated
    return Response.json({ data: { ...rest, providerConfig: LlmConfig.maskProviderConfig(decrypted) } })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const configId = parseInput(ModelConfigId, params.id)

    const [deleted] = await db()
      .delete(llmConfigTable)
      .where(and(eq(llmConfigTable.id, configId), eq(llmConfigTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Model config not found" })
    }

    await auditLog(auth, request, 204)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "models")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
