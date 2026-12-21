import { eq, sql } from "drizzle-orm"
import { DEFAULT_COMMUNITY_RELEASE_REPO } from "#lib/server/community-release-catalog.ts"
import { db } from "#db"
import { systemVersionTable } from "#schema"
import { z } from "zod"
import { resolveAdminConsoleVersion } from "#lib/server/activation-console-version.ts"
import { consoleUserAgent } from "#lib/server/console-user-agent.ts"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"
import { logger } from "#lib/server/server-logger.ts"
import { allowsLegacyCommunityReleaseDiscovery, refreshPublicReleaseVersions, refreshReleaseCatalog } from "#lib/server/release-catalog-service.ts"

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
}

const state: SchedulerState = {
  intervalId: null,
  isRunning: false,
}

const DEFAULT_INTERVAL_MS = 12 * 60 * 60 * 1000

const FETCH_TIMEOUT_MS = 10_000


export const GITHUB_API_VERSION = "2022-11-28"
export const MAX_RELEASE_BYTES = 256 * 1024

const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/
const RELEASE_TAG = /^v?\d{1,6}(\.\d{1,6}){0,3}([-+][0-9A-Za-z.-]{1,64})?$/

const GitHubRelease = z.object({
  tag_name: z.string().max(33).regex(RELEASE_TAG),
  html_url: z.string().url().max(2048),
})

export type LatestRelease = { readonly version: string; readonly releaseUrl: string }

function isReleasePage(raw: string, repo: string): boolean {
  const url = new URL(raw)
  return (
    url.protocol === "https:" &&
    url.hostname === "github.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.pathname.startsWith(`/${repo}/releases/`)
  )
}

export function parseGitHubRelease(data: unknown, repo: string): LatestRelease | null {
  const release = GitHubRelease.safeParse(data)
  if (!release.success || !isReleasePage(release.data.html_url, repo)) return null
  const tag = release.data.tag_name
  return { version: tag.startsWith("v") ? tag.slice(1) : tag, releaseUrl: release.data.html_url }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function fetchLatestRelease(options: {
  readonly repo: string
  readonly token: string
  readonly userAgent: string
  readonly fetchFn?: typeof fetch
}): Promise<LatestRelease | null> {
  if (!REPOSITORY.test(options.repo)) {
    logger.warn("version check: GITHUB_REPO must be owner/name")
    return null
  }
  const response = await (options.fetchFn ?? fetch)(`https://api.github.com/repos/${options.repo}/releases/latest`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      "User-Agent": options.userAgent,
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    await response.body?.cancel()
    logger.warn("version check: release API returned an error status", { status: response.status })
    return null
  }
  const text = await readCappedResponseText(response, MAX_RELEASE_BYTES)
  const parsed = text === null ? null : parseGitHubRelease(parseJson(text), options.repo)
  if (!parsed) logger.warn("version check: could not parse release response")
  return parsed
}

export function isNewerVersion(current: string, latest: string): boolean {
  const parse = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0)

  const cur = parse(current)
  const lat = parse(latest)
  const len = Math.max(cur.length, lat.length)

  for (let i = 0; i < len; i++) {
    const c = cur[i] ?? 0
    const l = lat[i] ?? 0
    if (l > c) return true
    if (l < c) return false
  }
  return false
}

export function filterUpdates(params: {
  tuiLatestVersion: string | null
  tuiReleaseUrl: string | null
  adminConsoleLatestVersion: string | null
  runningAdminConsoleVersion: string
  dismissedEntries: Array<{ component: string; version: string }>
}): Array<{
  component: "tui" | "admin_console"
  currentVersion: string | null
  latestVersion: string
  releaseUrl: string
}> {
  const dismissed = new Set(params.dismissedEntries.map((d) => `${d.component}:${d.version}`))

  const updates: Array<{
    component: "tui" | "admin_console"
    currentVersion: string | null
    latestVersion: string
    releaseUrl: string
  }> = []

  if (params.tuiLatestVersion && !dismissed.has(`tui:${params.tuiLatestVersion}`)) {
    updates.push({
      component: "tui",
      currentVersion: null,
      latestVersion: params.tuiLatestVersion,
      releaseUrl: params.tuiReleaseUrl || "",
    })
  }

  if (
    params.adminConsoleLatestVersion &&
    isNewerVersion(params.runningAdminConsoleVersion, params.adminConsoleLatestVersion) &&
    !dismissed.has(`admin_console:${params.adminConsoleLatestVersion}`)
  ) {
    updates.push({
      component: "admin_console",
      currentVersion: params.runningAdminConsoleVersion,
      latestVersion: params.adminConsoleLatestVersion,
      releaseUrl: "",
    })
  }

  return updates
}

async function checkLegacyRelease(repo: string, userAgent: string): Promise<void> {
  try {
    const parsed = await fetchLatestRelease({
      repo,
      token: process.env.GITHUB_TOKEN || "",
      userAgent,
    })
    if (!parsed) return

    const existing = await db().select({ id: systemVersionTable.id }).from(systemVersionTable).limit(1)

    if (existing.length > 0) {
      await db()
        .update(systemVersionTable)
        .set({
          tuiLatestVersion: parsed.version,
          tuiReleaseUrl: parsed.releaseUrl,
          lastCheckedAt: new Date(),
        })
        .where(eq(systemVersionTable.id, existing[0].id))
    } else {
      await db().insert(systemVersionTable).values({
        tuiLatestVersion: parsed.version,
        tuiReleaseUrl: parsed.releaseUrl,
        adminConsoleVersion: resolveAdminConsoleVersion(),
        lastCheckedAt: new Date(),
      })
    }
  } catch (err) {
    logger.warn("version check failed (air-gapped?)", { error: err })
  }
}

async function checkForUpdates(): Promise<void> {
  const repo = process.env.GITHUB_REPO || DEFAULT_COMMUNITY_RELEASE_REPO
  const userAgent = consoleUserAgent("Admin-Console")
  await Promise.all([
    allowsLegacyCommunityReleaseDiscovery().then((allowed) => allowed ? checkLegacyRelease(repo, userAgent) : undefined),
    refreshReleaseCatalog({ repo, userAgent, apiVersion: GITHUB_API_VERSION }),
    refreshPublicReleaseVersions(),
  ])
}

export function startVersionChecker(intervalMs: number = DEFAULT_INTERVAL_MS): void {
  if (process.env.UPDATE_CHECK_ENABLED === "false") {
    logger.info("version checker disabled via UPDATE_CHECK_ENABLED=false")
    return
  }

  if (state.isRunning) return

  state.isRunning = true

  checkForUpdates().catch((err) => {
    logger.error("version check initial run failed", { error: err })
  })

  state.intervalId = setInterval(() => {
    checkForUpdates().catch((err) => {
      logger.error("version check scheduled run failed", { error: err })
    })
  }, intervalMs)
}

export function stopVersionChecker(): void {
  if (state.intervalId) {
    clearInterval(state.intervalId)
    state.intervalId = null
  }
  state.isRunning = false
}
