export const BUILD_JOBS_ENV = "CARGO_BUILD_JOBS"
export const DEFAULT_CONTAINER_BUILD_JOBS = 2
export const MAX_CONTAINER_BUILD_JOBS = 64

const WHOLE_NUMBER = /^[0-9]{1,3}$/

export function containerBuildJobs(env: Readonly<Record<string, string | undefined>>): number {
  const configured = env[BUILD_JOBS_ENV]?.trim() ?? ""
  if (!WHOLE_NUMBER.test(configured)) return DEFAULT_CONTAINER_BUILD_JOBS
  const jobs = Number(configured)
  return jobs >= 1 && jobs <= MAX_CONTAINER_BUILD_JOBS ? jobs : DEFAULT_CONTAINER_BUILD_JOBS
}

export function containerBuildJobsArgs(env: Readonly<Record<string, string | undefined>>): readonly string[] {
  return ["-e", `${BUILD_JOBS_ENV}=${containerBuildJobs(env)}`]
}
