import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { EvaluationsModule } from "@vindcom/platform-core/enterprise-contracts/evaluations"
import { isEnterpriseEditionRequired } from "../errors.ts"
import { createCachedEnterpriseLoader } from "./cached-loader.ts"

export const EVALUATIONS_SPECIFIER = "@vindcom/admin-console-enterprise/evaluations"
export const EVALUATIONS_UNAVAILABLE_MESSAGE = "Evaluations are temporarily unavailable."

const evaluationsLoader = createCachedEnterpriseLoader<EvaluationsModule>("evaluations", async () => {
  const mod = await import("@vindcom/admin-console-enterprise/evaluations")
  const { createEvaluationsHost } = await import("../hosts/evaluations-host.ts")
  return mod.createEvaluationsConsole(createEvaluationsHost())
})

export async function loadEvaluations(): Promise<EvaluationsModule> {
  return evaluationsLoader.load()
}

export function isEvaluationsAbsent(error: unknown): boolean {
  if (!isEnterpriseEditionRequired(error)) return false
  return error.cause === undefined || isEnterpriseModuleAbsent(error.cause, EVALUATIONS_SPECIFIER)
}

export function requiredEvaluations(load: () => Promise<EvaluationsModule>): () => Promise<EvaluationsModule> {
  return async () => {
    try {
      return await load()
    } catch (error) {
      if (isEvaluationsAbsent(error)) throw error
      throw new ApiError(503, EVALUATIONS_UNAVAILABLE_MESSAGE, undefined, { cause: error })
    }
  }
}

export const requireEvaluations = requiredEvaluations(loadEvaluations)
