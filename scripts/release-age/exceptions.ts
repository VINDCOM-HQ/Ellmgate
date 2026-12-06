import { z } from "zod"
import { getJson, type SourceOptions } from "./http.ts"
import { type ReleaseAgeException, UPSTREAM_YANKED } from "./policy.ts"

const OSV_ECOSYSTEMS: Partial<Record<ReleaseAgeException["kind"], string>> = { npm: "npm", crate: "crates.io" }

const OsvEvent = z.object({ introduced: z.string().optional(), fixed: z.string().optional() })
const OsvAdvisory = z.object({
  id: z.string(),
  aliases: z.array(z.string()).optional(),
  affected: z
    .array(
      z.object({
        package: z.object({ ecosystem: z.string(), name: z.string() }).optional(),
        ranges: z.array(z.object({ type: z.string(), events: z.array(OsvEvent) })).optional(),
        versions: z.array(z.string()).optional(),
      }),
    )
    .optional(),
})

export type OsvAdvisoryRecord = z.infer<typeof OsvAdvisory>

function numeric(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function compareVersions(left: string, right: string): number | null {
  const a = numeric(left)
  const b = numeric(right)
  if (!a || !b) return null
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

export function exceptionProblem(exception: ReleaseAgeException, advisory: OsvAdvisoryRecord | null): string | null {
  if (!advisory) return `${exception.advisory} is not a published advisory in OSV`
  const ecosystem = OSV_ECOSYSTEMS[exception.kind]
  if (!ecosystem) return null
  const name = exception.fixes?.name ?? exception.name
  const version = exception.fixes?.version ?? exception.version
  const affected = (advisory.affected ?? []).filter(
    (item) => item.package?.ecosystem === ecosystem && item.package.name === name,
  )
  if (affected.length === 0) return `${exception.advisory} does not name ${ecosystem} package ${name}`
  if (affected.some((item) => item.versions?.includes(version))) {
    return `${exception.advisory} lists ${name} ${version} as affected`
  }
  const fixes = affected.flatMap((item) => (item.ranges ?? []).flatMap((range) => range.events))
  const fixed = fixes.some((event) => {
    if (!event.fixed) return false
    const comparison = compareVersions(version, event.fixed)
    return comparison !== null && comparison >= 0
  })
  return fixed ? null : `${name} ${version} is not at or after a fixed version of ${exception.advisory}`
}

const CrateVersions = z.object({ versions: z.array(z.object({ num: z.string(), yanked: z.boolean() })) })

export type CrateRelease = z.infer<typeof CrateVersions>["versions"][number]

function compatibilityLine(version: string): string | null {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(version)
  if (!match) return null
  return match[1] === "0" ? `0.${match[2]}` : (match[1] ?? null)
}

export function yankedProblem(exception: ReleaseAgeException, releases: CrateRelease[] | null): string | null {
  const label = `${exception.name} ${exception.version}`
  if (exception.kind !== "crate") return `${UPSTREAM_YANKED} applies only to crates, not ${label}`
  if (!releases) return `crates.io has no release list for ${exception.name}`
  const excepted = releases.find((release) => release.num === exception.version)
  if (!excepted || excepted.yanked) return `${label} is not a live release on crates.io`
  const line = compatibilityLine(exception.version)
  const earlier = releases.filter((release) => {
    const comparison = compareVersions(release.num, exception.version)
    return compatibilityLine(release.num) === line && comparison !== null && comparison < 0
  })
  if (earlier.length === 0) return `${label} has no earlier release in its line, so nothing was yanked`
  const previous = earlier.reduce((best, release) =>
    (compareVersions(release.num, best.num) ?? 0) > 0 ? release : best,
  )
  return previous.yanked ? null : `${label}: the release before it, ${previous.num}, is not yanked`
}

async function crateReleases(name: string, options: SourceOptions): Promise<CrateRelease[] | null> {
  const url = `https://crates.io/api/v1/crates/${encodeURIComponent(name)}/versions?per_page=100`
  const parsed = CrateVersions.safeParse(await getJson(url, options, {}))
  return parsed.success ? parsed.data.versions : null
}

export async function verifyExceptions(exceptions: ReleaseAgeException[], options: SourceOptions): Promise<string[]> {
  const problems: string[] = []
  for (const exception of exceptions) {
    if (exception.advisory === UPSTREAM_YANKED) {
      const problem = yankedProblem(
        exception,
        exception.kind === "crate" ? await crateReleases(exception.name, options) : null,
      )
      if (problem) problems.push(problem)
      continue
    }
    const body = await getJson(`https://api.osv.dev/v1/vulns/${encodeURIComponent(exception.advisory)}`, options, {})
    const parsed = OsvAdvisory.safeParse(body)
    const problem = exceptionProblem(exception, parsed.success ? parsed.data : null)
    if (problem) problems.push(problem)
  }
  return problems
}
