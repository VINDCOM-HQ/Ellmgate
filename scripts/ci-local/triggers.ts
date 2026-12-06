import { z } from "zod"

export const EVENTS = ["pull_request", "push"] as const
export type EventName = (typeof EVENTS)[number]

export type TriggerContext = {
  readonly event: EventName
  readonly branch: string
  readonly changedFiles: readonly string[]
}

export type EventFilter = {
  readonly branches?: readonly string[]
  readonly branchesIgnore?: readonly string[]
  readonly paths?: readonly string[]
  readonly pathsIgnore?: readonly string[]
  readonly tagsOnly?: boolean
}

export type WorkflowSource = { readonly file: string; readonly text: string }

const patternList = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (typeof value === "string" ? [value] : value))

const FilterSchema = z
  .object({
    branches: patternList.optional(),
    "branches-ignore": patternList.optional(),
    paths: patternList.optional(),
    "paths-ignore": patternList.optional(),
    tags: patternList.optional(),
    "tags-ignore": patternList.optional(),
  })
  .passthrough()

const OnSchema = z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())])

const WorkflowSchema = z.object({ on: OnSchema }).passthrough()

export function eventFilter(on: unknown, event: EventName): EventFilter | null {
  const parsed = OnSchema.parse(on)
  if (typeof parsed === "string") return parsed === event ? {} : null
  if (Array.isArray(parsed)) return parsed.includes(event) ? {} : null
  if (!(event in parsed)) return null
  const raw = parsed[event]
  if (raw === null || raw === undefined) return {}
  const filter = FilterSchema.parse(raw)
  const hasTags = filter.tags !== undefined || filter["tags-ignore"] !== undefined
  const hasBranches = filter.branches !== undefined || filter["branches-ignore"] !== undefined
  return {
    branches: filter.branches,
    branchesIgnore: filter["branches-ignore"],
    paths: filter.paths,
    pathsIgnore: filter["paths-ignore"],
    tagsOnly: event === "push" && hasTags && !hasBranches,
  }
}

export function matchesPatterns(value: string, patterns: readonly string[]): boolean {
  return patterns.reduce((matched, pattern) => {
    const negated = pattern.startsWith("!")
    const glob = new Bun.Glob(negated ? pattern.slice(1) : pattern)
    return glob.match(value) ? !negated : matched
  }, false)
}

function branchAllowed(filter: EventFilter, branch: string): boolean {
  if (filter.branches && !matchesPatterns(branch, filter.branches)) return false
  if (filter.branchesIgnore && matchesPatterns(branch, filter.branchesIgnore)) return false
  return true
}

function pathsAllowed(filter: EventFilter, files: readonly string[]): boolean {
  if (filter.paths) {
    const paths = filter.paths
    return files.some((file) => matchesPatterns(file, paths))
  }
  if (filter.pathsIgnore) {
    const ignored = filter.pathsIgnore
    return files.some((file) => !matchesPatterns(file, ignored))
  }
  return true
}

export function isTriggered(filter: EventFilter, context: TriggerContext): boolean {
  if (filter.tagsOnly) return false
  return branchAllowed(filter, context.branch) && pathsAllowed(filter, context.changedFiles)
}

export function workflowOn(text: string): unknown {
  return WorkflowSchema.parse(Bun.YAML.parse(text)).on
}

export function selectWorkflows(workflows: readonly WorkflowSource[], context: TriggerContext): string[] {
  return workflows
    .filter((workflow) => {
      const filter = eventFilter(workflowOn(workflow.text), context.event)
      return filter !== null && isTriggered(filter, context)
    })
    .map((workflow) => workflow.file)
}
