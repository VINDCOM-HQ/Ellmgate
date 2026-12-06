import { requireAuth } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { readModelsDevCatalog } from "#lib/server/models-dev.ts"
import { modelCatalogNotLoaded } from "#lib/server/model-pricing-resolution.ts"
import { SUPPORTED_PROVIDERS } from "../../../models/models-form-utils"
import type { RequestHandler } from "./$types"

export interface CatalogModel {
  id: string
  name: string
  family: string | null
  releaseDate: string | null
  knowledge: string | null
  contextLimit: number | null
  outputLimit: number | null
  reasoning: boolean
  toolCall: boolean
  openWeights: boolean
  inputModalities: string[]
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number } | null
}

export interface CatalogProvider {
  id: string
  name: string
  modelCount: number
  models: CatalogModel[]
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    await requireAuth(request)
    const data = await readModelsDevCatalog()
    if (!data) throw modelCatalogNotLoaded()

    const providers: CatalogProvider[] = []
    for (const { id, label } of SUPPORTED_PROVIDERS) {
      const info = data[id]
      if (!info) continue

      const models: CatalogModel[] = Object.values(info.models)
        .map((model) => ({
          id: model.id,
          name: model.name,
          family: model.family ?? null,
          releaseDate: model.release_date ?? null,
          knowledge: model.knowledge ?? null,
          contextLimit: model.limit?.context ?? null,
          outputLimit: model.limit?.output ?? null,
          reasoning: model.reasoning === true,
          toolCall: model.tool_call === true,
          openWeights: model.open_weights === true,
          inputModalities: model.modalities?.input ?? [],
          cost: model.cost
            ? {
                input: model.cost.input,
                output: model.cost.output,
                cacheRead: model.cost.cache_read ?? 0,
                cacheWrite: model.cost.cache_write ?? 0,
              }
            : null,
        }))
        .sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") || a.name.localeCompare(b.name))

      if (models.length === 0) continue
      providers.push({ id, name: label, modelCount: models.length, models })
    }

    return Response.json({ data: providers })
  } catch (e) {
    return handleError(e)
  }
}
