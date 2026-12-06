import type { EvaluationsModule } from "@vindcom/platform-core/enterprise-contracts/evaluations"
import { isEvaluationsAbsent, loadEvaluations } from "#lib/server/enterprise/loaders/evaluations.ts"
import {
  createEnterpriseJobsLifecycle,
  type EnterpriseJobsOptions,
  type EnterpriseJobsStart,
} from "#lib/server/enterprise-jobs-lifecycle.ts"
import { logger } from "#lib/server/server-logger.ts"

type SchedulerSource = Pick<EvaluationsModule, "backgroundJobs">
type SeedSource = Pick<EvaluationsModule, "seedDefaultSuites">

export type EvaluationSeedOutcome = "seeded" | "already_seeded" | "edition_absent" | "unavailable"

export type EvaluationSchedulersOptions = EnterpriseJobsOptions<SchedulerSource>

const schedulers = createEnterpriseJobsLifecycle<SchedulerSource>({
  label: "evaluation schedulers",
  load: loadEvaluations,
  isAbsent: isEvaluationsAbsent,
  jobs: (source) => source.backgroundJobs,
})

export async function startEvaluationSchedulers(options: EvaluationSchedulersOptions = {}): Promise<EnterpriseJobsStart> {
  return schedulers.start(options)
}

export function stopEvaluationSchedulers(): void {
  schedulers.stop()
}

export async function seedDefaultEvalSuitesIfInstalled(
  tenantId: string,
  load: () => Promise<SeedSource> = loadEvaluations,
): Promise<EvaluationSeedOutcome> {
  try {
    const evaluations = await load()
    return (await evaluations.seedDefaultSuites(tenantId)) ? "seeded" : "already_seeded"
  } catch (error) {
    if (isEvaluationsAbsent(error)) return "edition_absent"
    logger.error("default evaluation suites could not be seeded", { error })
    return "unavailable"
  }
}
