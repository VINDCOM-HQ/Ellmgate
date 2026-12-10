const STAR = "*"
const QUESTION = "?"

const ACTION_RANK: Readonly<Record<string, number>> = {
  allow: 0,
  ask_allow_session: 1,
  ask: 2,
  ask_every_time: 3,
  deny: 4,
}
const UNKNOWN_ACTION_RANK = 4

type GlobCounts = {
  readonly literals: number
  readonly doubleStars: number
  readonly stars: number
  readonly questions: number
  readonly starRun: number
}

const EMPTY_COUNTS: GlobCounts = { literals: 0, doubleStars: 0, stars: 0, questions: 0, starRun: 0 }

function closedRun(counts: GlobCounts): GlobCounts {
  if (counts.starRun === 0) return counts
  if (counts.starRun === 1) return { ...counts, stars: counts.stars + 1, starRun: 0 }
  return { ...counts, doubleStars: counts.doubleStars + 1, starRun: 0 }
}

function withSymbol(counts: GlobCounts, symbol: string): GlobCounts {
  if (symbol === STAR) return { ...counts, starRun: counts.starRun + 1 }
  const closed = closedRun(counts)
  return symbol === QUESTION
    ? { ...closed, questions: closed.questions + 1 }
    : { ...closed, literals: closed.literals + 1 }
}

export function globSpecificity(glob: string): readonly number[] {
  const counts = closedRun([...glob].reduce(withSymbol, EMPTY_COUNTS))
  const wildcards = counts.doubleStars + counts.stars + counts.questions
  const glyphs = counts.literals + counts.questions
  const shape = wildcards === 0 ? 2 : glyphs === 0 ? 0 : 1
  return [shape, counts.literals, -counts.doubleStars, -counts.stars, -counts.questions]
}

function compareTuples(left: readonly number[], right: readonly number[]): number {
  const index = left.findIndex((value, at) => value !== right[at])
  return index < 0 ? 0 : (left[index] ?? 0) - (right[index] ?? 0)
}

export function actionRank(action: string): number {
  return ACTION_RANK[action] ?? UNKNOWN_ACTION_RANK
}

export type RankedRule = { readonly permission: string; readonly pattern: string; readonly action: string }

export function ruleSpecificity(rule: Pick<RankedRule, "permission" | "pattern">): readonly number[] {
  return [...globSpecificity(rule.permission), ...globSpecificity(rule.pattern)]
}

export function compareRuleRank(left: RankedRule, right: RankedRule): number {
  return (
    compareTuples(ruleSpecificity(left), ruleSpecificity(right)) || actionRank(left.action) - actionRank(right.action)
  )
}

export function bySpecificity<T extends RankedRule>(rules: readonly T[]): T[] {
  return [...rules].sort(compareRuleRank)
}

export function mostSpecific<T extends RankedRule>(rules: readonly T[]): T | undefined {
  return bySpecificity(rules).at(-1)
}
