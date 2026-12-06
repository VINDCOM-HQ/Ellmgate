import { z } from "zod"

const REPO_SLUG = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/
const REQUEST_TIMEOUT_MS = 4000

const RepoReply = z.object({
  stargazers_count: z.number().int().nonnegative(),
  forks_count: z.number().int().nonnegative(),
})

export interface RepoStats {
  readonly stars: number
  readonly forks: number
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>

export async function fetchRepoStats(slug: string, fetcher: Fetcher = fetch): Promise<RepoStats | null> {
  if (!REPO_SLUG.test(slug)) return null
  try {
    const response = await fetcher(`https://api.github.com/repos/${slug}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "ellmgate-website-build" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!response.ok) return null
    const parsed = RepoReply.safeParse(await response.json())
    return parsed.success ? { stars: parsed.data.stargazers_count, forks: parsed.data.forks_count } : null
  } catch {
    return null
  }
}

export function formatStarCount(count: number): string {
  if (count < 1000) return String(count)
  const thousands = count / 1000
  return `${thousands >= 10 ? Math.round(thousands) : Math.round(thousands * 10) / 10}k`
}
