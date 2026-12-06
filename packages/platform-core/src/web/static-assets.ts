import { copyFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { collectInlineSources, htmlFiles, renderPolicy, staticSiteDirectives, type CspDirectives } from "./csp"

export interface StaticAssetsSite {
  readonly cspSources?: CspDirectives
  readonly redirects?: readonly string[]
  readonly notices?: string
}

export const NOTICES_PATH = "third-party-notices.txt"

export interface StaticAssetsSummary {
  readonly pages: number
  readonly scripts: number
  readonly styles: number
  readonly redirects: number
}

export const HEADER_LINE_LIMIT = 2000

export const STATIC_SITE_SECURITY_HEADERS: readonly (readonly [string, string])[] = [
  ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  [
    "Permissions-Policy",
    "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), idle-detection=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=(), xr-spatial-tracking=()",
  ],
  ["Cross-Origin-Opener-Policy", "same-origin"],
  ["Cross-Origin-Resource-Policy", "same-origin"],
]

const HASHED_ASSETS_RULE = "/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n"
const UNSAFE_RULE_CHARACTERS = /[\r\n]/
const COMMAND_USAGE = "write-static-assets <dist directory>"

function headerLine(name: string, value: string): string {
  const line = `  ${name}: ${value}`
  if (line.length > HEADER_LINE_LIMIT) {
    throw new Error(`${name} is ${line.length} characters; a _headers line may hold at most ${HEADER_LINE_LIMIT}`)
  }
  return line
}

export function headersFile(policy: string): string {
  const lines = [
    "/*",
    ...STATIC_SITE_SECURITY_HEADERS.map(([name, value]) => headerLine(name, value)),
    headerLine("Content-Security-Policy", policy),
  ]
  return `${lines.join("\n")}\n${HASHED_ASSETS_RULE}`
}

export function redirectsFile(rules: readonly string[]): string {
  const unsafe = rules.filter((rule) => UNSAFE_RULE_CHARACTERS.test(rule))
  if (unsafe.length > 0) throw new Error("A redirect rule must be a single line")
  return rules.map((rule) => `${rule}\n`).join("")
}

export function writeStaticAssets(distDir: string, site: StaticAssetsSite): StaticAssetsSummary {
  const dist = resolve(distDir)
  const files = htmlFiles(dist)
  if (files.length === 0) throw new Error(`No HTML files under ${distDir}`)
  const inline = collectInlineSources(files)
  const policy = renderPolicy(staticSiteDirectives(inline, site.cspSources ?? {}))
  writeFileSync(join(dist, "_headers"), headersFile(policy), "utf8")
  const redirects = site.redirects ?? []
  if (redirects.length > 0) writeFileSync(join(dist, "_redirects"), redirectsFile(redirects), "utf8")
  if (site.notices !== undefined) copyFileSync(resolve(site.notices), join(dist, NOTICES_PATH))
  return {
    pages: files.length,
    scripts: inline.scripts.length,
    styles: inline.styles.length,
    redirects: redirects.length,
  }
}

export function runStaticAssetsCommand(argv: readonly string[], site: StaticAssetsSite): number {
  const [distArg] = argv
  try {
    if (!distArg) throw new Error(`Usage: ${COMMAND_USAGE}`)
    const summary = writeStaticAssets(distArg, site)
    process.stdout.write(
      `Static asset files written to ${distArg}: ${summary.pages} pages, ${summary.scripts} script hashes, ${summary.styles} style hashes, ${summary.redirects} redirects\n`,
    )
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}
