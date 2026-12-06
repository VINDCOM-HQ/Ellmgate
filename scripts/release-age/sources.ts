import { z } from "zod"
import type { Entry } from "./entries.ts"
import { getJson, latest, type SourceOptions, toDate } from "./http.ts"
import { imageCreatedAt } from "./images.ts"
import { MINIMUM_AGE_DAYS } from "./policy.ts"

const CRATES_PAUSE_MS = 1100
const EVENT_PAGES = 3
const EVENTS_PER_PAGE = 100
const MINIMUM_FEED_DAYS = 7
const DAY_MS = 86_400_000

const NpmPackument = z.object({ time: z.record(z.string(), z.string()) })
const CrateVersion = z.object({ version: z.object({ created_at: z.string(), yanked: z.boolean() }) })
const GitCommit = z.object({ commit: z.object({ committer: z.object({ date: z.string() }) }) })
const GitRelease = z.object({ published_at: z.string().nullable() })
const GitCompare = z.object({ status: z.string() })
const GitObject = z.object({ object: z.object({ sha: z.string(), type: z.string() }) })
const RepoEvent = z.object({
  type: z.string(),
  created_at: z.string(),
  payload: z.object({
    ref: z.string().nullish(),
    head: z.string().nullish(),
    commits: z.array(z.object({ sha: z.string() })).nullish(),
  }),
})

export async function releasedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  switch (entry.kind) {
    case "npm":
      return npmReleasedAt(entry, options)
    case "crate":
      return crateReleasedAt(entry, options)
    case "action":
      return actionReleasedAt(entry, options)
    case "tool":
      return toolReleasedAt(entry, options)
    case "provider":
      return providerReleasedAt(entry, options)
    case "image":
      return imageCreatedAt(entry, options)
    case "unverified":
      return null
  }
}

async function npmReleasedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  const body = await getJson(`https://registry.npmjs.org/${entry.name.replace("/", "%2F")}`, options, {})
  const parsed = NpmPackument.safeParse(body)
  return parsed.success ? toDate(parsed.data.time[entry.version]) : null
}

async function crateReleasedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  await options.pause(CRATES_PAUSE_MS)
  const url = `https://crates.io/api/v1/crates/${encodeURIComponent(entry.name)}/${encodeURIComponent(entry.version)}`
  const parsed = CrateVersion.safeParse(await getJson(url, options, {}))
  return parsed.success && !parsed.data.version.yanked ? toDate(parsed.data.version.created_at) : null
}

async function actionReleasedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  if (!entry.hint) return null
  const ref = await resolveRef(entry.name, entry.hint, options)
  if (!ref || !(await reaches(entry.name, entry.version, ref.sha, options))) return null
  const quiet = await refQuietSince(entry.name, ref.name, entry.version, options)
  if (quiet !== "quiet") return quiet
  return latest([
    await commitDate(entry.name, entry.version, options),
    await githubReleaseAt(entry.name, [entry.hint], options),
  ])
}

async function toolReleasedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  const tags = toolTags(entry)
  const released = await githubReleaseAt(entry.name, tags, options)
  if (released) return released
  for (const tag of tags) {
    const ref = await resolveRef(entry.name, tag, options)
    if (!ref) continue
    const quiet = await refQuietSince(entry.name, ref.name, ref.sha, options)
    return quiet === "quiet" ? commitDate(entry.name, ref.sha, options) : quiet
  }
  return null
}

function toolTags(entry: Entry): string[] {
  const tags = [`v${entry.version}`, entry.version]
  return entry.hint ? [...tags, `${entry.hint}/v${entry.version}`, `${entry.hint}-v${entry.version}`] : tags
}

async function providerReleasedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  const parts = entry.name.split("/")
  const namespace = parts.at(-2)
  const type = parts.at(-1)
  if (!namespace || !type) return null
  return githubReleaseAt(`${namespace}/terraform-provider-${type}`, [`v${entry.version}`], options)
}

async function githubReleaseAt(repository: string, tags: string[], options: SourceOptions): Promise<Date | null> {
  for (const tag of tags) {
    const url = `${api(repository)}/releases/tags/${encodeURIComponent(tag)}`
    const parsed = GitRelease.safeParse(await getJson(url, options, github(options)))
    const date = parsed.success ? toDate(parsed.data.published_at ?? undefined) : null
    if (date) return date
  }
  return null
}

async function commitDate(repository: string, sha: string, options: SourceOptions): Promise<Date | null> {
  const parsed = GitCommit.safeParse(await getJson(`${api(repository)}/commits/${sha}`, options, github(options)))
  return parsed.success ? toDate(parsed.data.commit.committer.date) : null
}

type ResolvedRef = { name: string; sha: string }

async function reaches(repository: string, pinned: string, refSha: string, options: SourceOptions): Promise<boolean> {
  if (pinned === refSha) return true
  const compare = GitCompare.safeParse(
    await getJson(`${api(repository)}/compare/${pinned}...${refSha}`, options, github(options)),
  )
  return compare.success && (compare.data.status === "ahead" || compare.data.status === "identical")
}

async function resolveRef(repository: string, name: string, options: SourceOptions): Promise<ResolvedRef | null> {
  for (const path of ["tags", "heads"]) {
    const url = `${api(repository)}/git/ref/${path}/${name.split("/").map(encodeURIComponent).join("/")}`
    const ref = GitObject.safeParse(await getJson(url, options, github(options)))
    if (!ref.success) continue
    if (ref.data.object.type === "commit") return { name, sha: ref.data.object.sha }
    if (ref.data.object.type !== "tag") return null
    const tagUrl = `${api(repository)}/git/tags/${ref.data.object.sha}`
    const tag = GitObject.safeParse(await getJson(tagUrl, options, github(options)))
    return tag.success && tag.data.object.type === "commit" ? { name, sha: tag.data.object.sha } : null
  }
  return null
}

async function refQuietSince(
  repository: string,
  ref: string,
  sha: string,
  options: SourceOptions,
): Promise<Date | null | "quiet"> {
  const windowStart = options.now.getTime() - MINIMUM_AGE_DAYS * DAY_MS
  const feedFloor = options.now.getTime() - MINIMUM_FEED_DAYS * DAY_MS
  const touches: Date[] = []
  let reachedBack = Number.POSITIVE_INFINITY
  for (let page = 1; page <= EVENT_PAGES; page += 1) {
    const url = `${api(repository)}/events?per_page=${EVENTS_PER_PAGE}&page=${page}`
    const parsed = z.array(RepoEvent).safeParse(await getJson(url, options, github(options)))
    if (!parsed.success) return null
    for (const event of parsed.data) {
      if (touchesRef(event, ref, sha)) touches.push(new Date(event.created_at))
    }
    if (touches.length > 0) return latest(touches)
    const oldest = parsed.data.at(-1)
    if (oldest) reachedBack = new Date(oldest.created_at).getTime()
    if (parsed.data.length < EVENTS_PER_PAGE || reachedBack <= windowStart) return "quiet"
  }
  return reachedBack <= feedFloor ? "quiet" : null
}

function touchesRef(event: z.infer<typeof RepoEvent>, ref: string, sha: string): boolean {
  const { type, payload } = event
  if (type === "CreateEvent" || type === "DeleteEvent") return payload.ref === ref
  if (type === "PushEvent") return payload.head === sha || (payload.commits ?? []).some((commit) => commit.sha === sha)
  return false
}

function api(repository: string): string {
  return `https://api.github.com/repos/${repository}`
}

function github(options: SourceOptions): Record<string, string> {
  const base = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }
  return options.githubToken ? { ...base, Authorization: `Bearer ${options.githubToken}` } : base
}

export type { Fetcher, SourceOptions } from "./http.ts"
export { imageLocation } from "./images.ts"
