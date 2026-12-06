import { z } from "zod"
import type { Entry } from "./entries.ts"
import { getJson, latest, type SourceOptions, toDate, USER_AGENT } from "./http.ts"

const ATTEMPTS = 3
const EARLIEST_CREDIBLE_BUILD = new Date("2015-01-01T00:00:00Z")
const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ")

const ManifestIndex = z.object({
  manifests: z.array(
    z.object({ digest: z.string(), platform: z.object({ os: z.string(), architecture: z.string() }).optional() }),
  ),
  annotations: z.record(z.string(), z.string()).optional(),
})
const ImageManifest = z.object({ config: z.object({ digest: z.string() }) })
const ImageConfig = z.object({ created: z.string().optional() })
const TokenResponse = z.object({ token: z.string().optional(), access_token: z.string().optional() })
const HubTag = z.object({ digest: z.string().nullish(), tag_last_pushed: z.string().nullish() })
const GoogleTags = z.object({
  manifest: z.record(z.string(), z.object({ timeUploadedMs: z.string().optional() })).optional(),
})

type Registry = { registry: string; repository: string; base: string; headers: Record<string, string> }

export function imageLocation(name: string): { registry: string; repository: string } {
  const first = name.split("/")[0] ?? ""
  const hasRegistry = name.includes("/") && (first.includes(".") || first.includes(":") || first === "localhost")
  const registry = hasRegistry ? first : "docker.io"
  const path = hasRegistry ? name.slice(first.length + 1) : name
  const dockerHub = registry === "docker.io" || registry === "registry-1.docker.io" || registry === "index.docker.io"
  if (dockerHub) return { registry: "registry-1.docker.io", repository: path.includes("/") ? path : `library/${path}` }
  return { registry, repository: path }
}

export async function imageCreatedAt(entry: Entry, options: SourceOptions): Promise<Date | null> {
  const { registry, repository } = imageLocation(entry.name)
  const base = `https://${registry}/v2/${repository}`
  const token = await registryToken(`${base}/manifests/${entry.version}`, options)
  const headers = { Accept: MANIFEST_TYPES, ...(token ? { Authorization: `Bearer ${token}` } : {}) }
  const target: Registry = { registry, repository, base, headers }
  const built = await builtAt(target, entry.version, options)
  const uploaded = await uploadedAt(target, entry, options)
  if (uploaded) return latest([uploaded, built])
  return built && built >= EARLIEST_CREDIBLE_BUILD ? built : null
}

async function builtAt(target: Registry, digest: string, options: SourceOptions): Promise<Date | null> {
  const top = await getJson(`${target.base}/manifests/${digest}`, options, target.headers)
  const index = ManifestIndex.safeParse(top)
  if (!index.success) return configCreated(target, top, options)
  const annotated = toDate(index.data.annotations?.["org.opencontainers.image.created"])
  const children = index.data.manifests.filter((item) => item.platform?.os !== "unknown")
  const dates: (Date | null)[] = [annotated]
  for (const child of children) {
    const manifest = await getJson(`${target.base}/manifests/${child.digest}`, options, target.headers)
    const created = await configCreated(target, manifest, options)
    if (!created) return null
    dates.push(created)
  }
  return children.length > 0 ? latest(dates) : null
}

async function configCreated(target: Registry, manifest: unknown, options: SourceOptions): Promise<Date | null> {
  const parsed = ImageManifest.safeParse(manifest)
  if (!parsed.success) return null
  const config = ImageConfig.safeParse(
    await getJson(`${target.base}/blobs/${parsed.data.config.digest}`, options, target.headers),
  )
  return config.success ? toDate(config.data.created) : null
}

async function uploadedAt(target: Registry, entry: Entry, options: SourceOptions): Promise<Date | null> {
  if (target.registry === "registry-1.docker.io") return dockerHubPushedAt(target.repository, entry, options)
  if (
    target.registry === "gcr.io" ||
    target.registry.endsWith(".gcr.io") ||
    target.registry.endsWith("-docker.pkg.dev")
  ) {
    return googleUploadedAt(target, entry.version, options)
  }
  return null
}

async function dockerHubPushedAt(repository: string, entry: Entry, options: SourceOptions): Promise<Date | null> {
  if (!entry.hint) return null
  const [namespace, name] = repository.split("/")
  if (!namespace || !name) return null
  const url = `https://hub.docker.com/v2/namespaces/${namespace}/repositories/${name}/tags/${encodeURIComponent(entry.hint)}`
  const tag = HubTag.safeParse(await getJson(url, options, {}))
  if (!tag.success || tag.data.digest !== entry.version) return null
  return toDate(tag.data.tag_last_pushed ?? undefined)
}

async function googleUploadedAt(target: Registry, digest: string, options: SourceOptions): Promise<Date | null> {
  const tags = GoogleTags.safeParse(await getJson(`${target.base}/tags/list`, options, target.headers))
  const uploaded = tags.success ? tags.data.manifest?.[digest]?.timeUploadedMs : undefined
  return uploaded ? toDate(Number(uploaded)) : null
}

async function registryToken(url: string, options: SourceOptions): Promise<string | null> {
  let probe: Response | null = null
  for (let attempt = 1; attempt <= ATTEMPTS && (probe === null || probe.status >= 500); attempt += 1) {
    if (probe !== null) await options.pause(attempt * 2000)
    probe = await options.fetcher(url, {
      method: "HEAD",
      headers: { Accept: MANIFEST_TYPES, "User-Agent": USER_AGENT },
    })
  }
  if (probe?.status !== 401) return null
  const challenge = probe.headers.get("www-authenticate") ?? ""
  const fields = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]))
  if (!fields.realm?.startsWith("https://")) return null
  const tokenUrl = new URL(fields.realm)
  if (fields.service) tokenUrl.searchParams.set("service", fields.service)
  if (fields.scope) tokenUrl.searchParams.set("scope", fields.scope)
  const parsed = TokenResponse.safeParse(await getJson(tokenUrl.toString(), options, {}))
  return parsed.success ? (parsed.data.token ?? parsed.data.access_token ?? null) : null
}
