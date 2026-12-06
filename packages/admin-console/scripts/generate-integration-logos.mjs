import { mkdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import * as simpleIcons from "simple-icons"

const __dirname = dirname(fileURLToPath(import.meta.url))
const outputDir = join(__dirname, "../static/assets/integrations")

const simpleIconKey = (slug) =>
  `si${slug.replace(/(^|[^a-zA-Z0-9])([a-zA-Z0-9])/g, (_, __, char) => char.toUpperCase())}`

const ICON_SOURCES = {
  github: { kind: "simple", slug: "github" },
  n8n: { kind: "simple", slug: "n8n" },
  atlassian: { kind: "simple", slug: "atlassian" },
  linear: { kind: "simple", slug: "linear" },
  notion: { kind: "simple", slug: "notion" },
  slack: { kind: "cdn", slug: "slack", version: 11 },
  sentry: { kind: "simple", slug: "sentry" },
  figma: { kind: "simple", slug: "figma" },
  supabase: { kind: "simple", slug: "supabase" },
  vercel: { kind: "simple", slug: "vercel" },
  cloudflare: { kind: "simple", slug: "cloudflare" },
  datadog: { kind: "simple", slug: "datadog" },
  stripe: { kind: "simple", slug: "stripe" },
  gitlab: { kind: "simple", slug: "gitlab" },
  azuredevops: { kind: "cdn", slug: "azuredevops", version: 11 },
  bitbucket: { kind: "simple", slug: "bitbucket" },
  asana: { kind: "simple", slug: "asana" },
  clickup: { kind: "simple", slug: "clickup" },
  googleworkspace: { kind: "simple", slug: "google" },
  microsoftteams: { kind: "cdn", slug: "microsoftteams", version: 11 },
  zapier: { kind: "simple", slug: "zapier" },
  make: { kind: "simple", slug: "make" },
  newrelic: { kind: "simple", slug: "newrelic" },
  pagerduty: { kind: "simple", slug: "pagerduty" },
  grafana: { kind: "simple", slug: "grafana" },
  neon: { kind: "simple", slug: "neon" },
  mongodb: { kind: "simple", slug: "mongodb" },
  canva: { kind: "cdn", slug: "canva", version: 11 },
  hubspot: { kind: "simple", slug: "hubspot" },
  salesforce: { kind: "cdn", slug: "salesforce", version: 11 },
  context7: {
    kind: "url",
    url: "https://raw.githubusercontent.com/upstash/context7/master/public/context7-icon.svg",
    viewBox: "0 0 28 28",
  },
  firecrawl: {
    kind: "url",
    url: "https://cdn.jsdelivr.net/gh/gilbarbara/logos@875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos/firecrawl-icon.svg",
  },
  tavily: {
    kind: "url",
    url: "https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg@1.74.0/icons/tavily.svg",
  },
  monday: {
    kind: "url",
    url: "https://cdn.jsdelivr.net/gh/gilbarbara/logos@875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos/monday-icon.svg",
  },
}

const toWhiteSvg = (pathData, viewBox = "0 0 24 24") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-hidden="true">\n  <path fill="#ffffff" d="${pathData}"/>\n</svg>\n`

const toWhiteMultiPathSvg = (paths, viewBox = "0 0 24 24") => {
  const body = paths.map((d) => `  <path fill="#ffffff" d="${d}"/>`).join("\n")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-hidden="true">\n${body}\n</svg>\n`
}

const extractPathsFromSvg = (svg) => {
  const matches = [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)]
  return matches.map((match) => match[1])
}

const normalizeExternalSvg = (svg, viewBoxOverride) => {
  const viewBoxMatch = svg.match(/viewBox="([^"]+)"/)
  const viewBox = viewBoxOverride ?? viewBoxMatch?.[1] ?? "0 0 24 24"
  const paths = extractPathsFromSvg(svg)
  if (paths.length === 0) {
    throw new Error("No paths found in SVG")
  }
  if (paths.length === 1) {
    return toWhiteSvg(paths[0], viewBox)
  }
  return toWhiteMultiPathSvg(paths, viewBox)
}

const getSimpleIcon = (slug) => {
  const key = simpleIconKey(slug)
  const icon = simpleIcons[key]
  if (!icon) {
    throw new Error(`Simple icon not found: ${slug} (${key})`)
  }
  return icon
}

const fetchCdnIcon = async (slug, version) => {
  const response = await fetch(`https://cdn.jsdelivr.net/npm/simple-icons@v${version}/icons/${slug}.svg`)
  if (!response.ok) {
    throw new Error(`CDN fetch failed for ${slug}@${version}: ${response.status}`)
  }
  return response.text()
}

const generateIcon = async (name, source) => {
  if (source.kind === "simple") {
    const icon = getSimpleIcon(source.slug)
    return toWhiteSvg(icon.path)
  }
  if (source.kind === "cdn") {
    const svg = await fetchCdnIcon(source.slug, source.version)
    return normalizeExternalSvg(svg)
  }
  if (source.kind === "url") {
    const response = await fetch(source.url)
    if (!response.ok) {
      throw new Error(`URL fetch failed for ${name}: ${response.status}`)
    }
    const svg = await response.text()
    return normalizeExternalSvg(svg, source.viewBox)
  }
  if (source.kind === "inline") {
    return toWhiteMultiPathSvg(source.paths, source.viewBox ?? "0 0 24 24")
  }
  throw new Error(`Unknown source kind for ${name}`)
}

await mkdir(outputDir, { recursive: true })

const results = await Promise.all(
  Object.entries(ICON_SOURCES).map(async ([name, source]) => {
    const svg = await generateIcon(name, source)
    await writeFile(join(outputDir, `${name}.svg`), svg)
    return name
  }),
)

process.stdout.write(`Generated ${results.length} integration logos in ${outputDir}\n`)
