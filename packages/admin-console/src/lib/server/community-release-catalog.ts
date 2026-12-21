import { z } from "zod"
import { MAX_SIGNED_RELEASE_CATALOG_BYTES } from "@vindcom/platform-core/version/release-catalog"
import { readCappedResponseText } from "#lib/server/capped-response-text.ts"

const MAX_RESPONSE_BYTES = 256 * 1024
const DEADLINE_MS = 10_000
const ASSET_NAME = "ellmgate-release-catalog.jws"
export const DEFAULT_COMMUNITY_RELEASE_REPO = "VINDCOM-HQ/ellmgate"
const RELEASE_REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/
const ASSET_HOSTS = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"])

const GitHubRelease = z.object({
  assets: z.array(z.object({
    id: z.number().int().positive(),
    name: z.string(),
  })),
})

function trustedAssetRedirect(raw: string | null): URL | null {
  if (raw === null) return null
  try {
    const url = new URL(raw)
    return url.protocol === "https:" &&
      !url.port && !url.username && !url.password && !url.hash &&
      ASSET_HOSTS.has(url.hostname)
      ? url
      : null
  } catch {
    return null
  }
}

async function boundedText(response: Response, limit: number): Promise<string | null> {
  if (!response.ok || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel()
    return null
  }
  return readCappedResponseText(response, limit)
}

export function isCommunityReleaseRepository(repo: string): boolean {
  return RELEASE_REPOSITORY.test(repo) && !/\/\.{1,2}$/.test(repo)
}

export async function fetchCommunityReleaseCatalog(options: {
  readonly repo: string
  readonly apiVersion: string
  readonly userAgent: string
  readonly fetchFn?: typeof fetch
}): Promise<string | null> {
  if (!isCommunityReleaseRepository(options.repo)) return null

  const request = options.fetchFn ?? fetch
  const signal = AbortSignal.timeout(DEADLINE_MS)
  const headers = { "User-Agent": options.userAgent, "X-GitHub-Api-Version": options.apiVersion }
  const api = `https://api.github.com/repos/${options.repo}/releases`
  const metadata = await request(`${api}/latest`, {
    headers: { ...headers, Accept: "application/vnd.github+json" },
    redirect: "error",
    signal,
  })
  const body = await boundedText(metadata, MAX_RESPONSE_BYTES)
  if (!body) return null

  let release: z.infer<typeof GitHubRelease>
  try {
    release = GitHubRelease.parse(JSON.parse(body))
  } catch {
    return null
  }

  const matches = release.assets.filter((asset) => asset.name === ASSET_NAME)
  const [asset] = matches
  if (matches.length !== 1 || !asset) return null

  const binary = await request(`${api}/assets/${asset.id}`, {
    headers: { ...headers, Accept: "application/octet-stream" },
    redirect: "manual",
    signal,
  })
  if (binary.status !== 302) return boundedText(binary, MAX_SIGNED_RELEASE_CATALOG_BYTES)
  const redirect = trustedAssetRedirect(binary.headers.get("location"))
  await binary.body?.cancel()
  if (!redirect) return null

  const content = await request(redirect, {
    headers: { "User-Agent": options.userAgent },
    redirect: "error",
    signal,
  })
  return boundedText(content, MAX_SIGNED_RELEASE_CATALOG_BYTES)
}
