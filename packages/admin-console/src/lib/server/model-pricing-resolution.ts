import { ApiError } from "#lib/server/api-utils.ts"
import { readModelsDevCatalog } from "#lib/server/models-dev.ts"
import {
  catalogueRatesFrom,
  completeCacheRates,
  type CatalogueSource,
  type PricingRates,
} from "#lib/server/usage-pricing.ts"

export const MODEL_CATALOG_NOT_LOADED = "model_catalog_not_loaded"

export function modelCatalogNotLoaded(): ApiError {
  return new ApiError(503, "The model catalogue has not been loaded yet", MODEL_CATALOG_NOT_LOADED, {
    retryAfterSeconds: 60,
  })
}

export type CataloguePricing = {
  providerId: string
  modelId: string
  source: CatalogueSource
  rates: PricingRates
}

export async function resolveCataloguePricing(input: {
  providerId: string
  modelId: string
}): Promise<CataloguePricing> {
  const data = await readModelsDevCatalog()
  if (!data) throw modelCatalogNotLoaded()
  const catalogue = catalogueRatesFrom(data, input.providerId, input.modelId)
  if (!catalogue) {
    throw new ApiError(404, "This model is not in the model catalogue", "not_found")
  }
  return {
    providerId: input.providerId,
    modelId: input.modelId,
    source: catalogue.source,
    rates: completeCacheRates(catalogue.rates, null),
  }
}
