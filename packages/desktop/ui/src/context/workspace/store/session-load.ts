import type { RootLoadArgs, RootLoadResult } from "./types"

export async function loadRootSessionsWithFallback(input: RootLoadArgs): Promise<RootLoadResult> {
  const base = { rootsOnly: true as const }
  const limited = await input.list({ ...base, limit: input.limit }).then(
    (result) => ({ data: result.data?.data, ok: true }),
    () => ({ data: undefined, ok: false }),
  )
  if (limited.ok) return { data: limited.data, limit: input.limit, limited: true }
  input.onFallback()
  const full = await input.list(base)
  return { data: full.data?.data, limit: input.limit, limited: false }
}

export function estimateRootSessionTotal(input: { count: number; limit: number; limited: boolean }) {
  const mayHaveMore = input.limited && input.count >= input.limit
  return mayHaveMore ? input.count + 1 : input.count
}
