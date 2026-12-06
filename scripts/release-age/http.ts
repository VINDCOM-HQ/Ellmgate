export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>

export type SourceOptions = {
  fetcher: Fetcher
  githubToken?: string
  pause: (ms: number) => Promise<void>
  now: Date
}

export const USER_AGENT = "release-age-check/1.0 (+https://github.com/VINDCOM-HQ)"
const ATTEMPTS = 3

export async function getJson(url: string, options: SourceOptions, headers: Record<string, string>): Promise<unknown> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const response = await options.fetcher(url, { headers: { "User-Agent": USER_AGENT, ...headers } })
    if (response.ok) return response.json()
    if (response.status === 404) return null
    if (attempt < ATTEMPTS) await options.pause(attempt * 2000)
  }
  return null
}

export function latest(dates: (Date | null)[]): Date | null {
  return dates.reduce<Date | null>((best, date) => (date && (!best || date > best) ? date : best), null)
}

export function toDate(value: string | number | undefined): Date | null {
  if (value === undefined || value === "") return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}
