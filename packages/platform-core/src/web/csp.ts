import { createHash } from "node:crypto"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

export type CspDirectives = Readonly<Record<string, readonly string[]>>

export interface InlineSources {
  readonly scripts: readonly string[]
  readonly styles: readonly string[]
}

const SCRIPT_ELEMENT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
const STYLE_ELEMENT = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi
const SRC_ATTRIBUTE = /(?:^|\s)src\s*=/i
const TYPE_ATTRIBUTE = /(?:^|\s)type\s*=\s*["']?([^"'\s>]*)/i
const EXECUTABLE_TYPES: ReadonlySet<string> = new Set(["", "module", "text/javascript", "application/javascript"])
const EVENT_HANDLER_ATTRIBUTE = /<[a-z][^<>]*?\s(on[a-z]+)\s*=/gi
const JAVASCRIPT_URL = /\s(?:href|src|action|formaction)\s*=\s*["']?\s*javascript:/i
const UNSAFE_POLICY_CHARACTERS = /["\r\n\\]/

const DIRECTIVE_ORDER: readonly string[] = [
  "default-src",
  "script-src",
  "style-src",
  "style-src-elem",
  "style-src-attr",
  "img-src",
  "font-src",
  "connect-src",
  "worker-src",
  "manifest-src",
  "object-src",
  "base-uri",
  "form-action",
  "frame-ancestors",
  "upgrade-insecure-requests",
]

const STATIC_SITE_BASE: CspDirectives = {
  "default-src": ["'none'"],
  "script-src": ["'self'"],
  "style-src": ["'self'"],
  "style-src-elem": ["'self'"],
  "style-src-attr": ["'unsafe-inline'"],
  "img-src": ["'self'"],
  "font-src": ["'self'"],
  "connect-src": ["'self'"],
  "manifest-src": ["'self'"],
  "object-src": ["'none'"],
  "base-uri": ["'none'"],
  "form-action": ["'self'"],
  "frame-ancestors": ["'none'"],
  "upgrade-insecure-requests": [],
}

export function sha256Source(text: string): string {
  return `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`
}

function isExecutableScript(attributes: string): boolean {
  if (SRC_ATTRIBUTE.test(attributes)) return false
  const type = TYPE_ATTRIBUTE.exec(attributes)?.[1]?.toLowerCase() ?? ""
  return EXECUTABLE_TYPES.has(type)
}

export function inlineScripts(html: string): readonly string[] {
  return [...html.matchAll(SCRIPT_ELEMENT)]
    .filter((match) => isExecutableScript(match[1] ?? ""))
    .map((match) => match[2] ?? "")
}

export function inlineStyles(html: string): readonly string[] {
  return [...html.matchAll(STYLE_ELEMENT)].map((match) => match[1] ?? "")
}

function withoutScriptBodies(html: string): string {
  return html.replace(SCRIPT_ELEMENT, "<script></script>")
}

export function scriptAttributeViolations(html: string): readonly string[] {
  const markup = withoutScriptBodies(html)
  const handlers = [...markup.matchAll(EVENT_HANDLER_ATTRIBUTE)].map((match) => `${match[1]} attribute`)
  return JAVASCRIPT_URL.test(markup) ? [...handlers, "javascript: URL"] : handlers
}

export function htmlFiles(dir: string): readonly string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return htmlFiles(path)
    return name.endsWith(".html") ? [path] : []
  })
}

function uniqueSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values)].sort()
}

export function collectInlineSources(files: readonly string[]): InlineSources {
  const documents = files.map((file) => ({ file, html: readFileSync(file, "utf8") }))
  const violations = documents.flatMap(({ file, html }) =>
    scriptAttributeViolations(html).map((violation) => `${file}: ${violation}`),
  )
  if (violations.length > 0) {
    throw new Error(`Inline script attributes are not allowed by the CSP:\n${violations.join("\n")}`)
  }
  return {
    scripts: uniqueSorted(documents.flatMap(({ html }) => inlineScripts(html)).map(sha256Source)),
    styles: uniqueSorted(documents.flatMap(({ html }) => inlineStyles(html)).map(sha256Source)),
  }
}

export function staticSiteDirectives(inline: InlineSources, extraSources: CspDirectives = {}): CspDirectives {
  const unknown = Object.keys(extraSources).filter((name) => !DIRECTIVE_ORDER.includes(name))
  if (unknown.length > 0) throw new Error(`Unsupported CSP directives: ${unknown.join(", ")}`)
  const hashes: CspDirectives = {
    "script-src": inline.scripts,
    "style-src": inline.styles,
    "style-src-elem": inline.styles,
  }
  return Object.fromEntries(
    DIRECTIVE_ORDER.filter((name) => name in STATIC_SITE_BASE || name in extraSources).map((name) => [
      name,
      [...(STATIC_SITE_BASE[name] ?? []), ...(extraSources[name] ?? []), ...(hashes[name] ?? [])],
    ]),
  )
}

export function renderPolicy(directives: CspDirectives): string {
  const policy = Object.entries(directives)
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ")
  if (UNSAFE_POLICY_CHARACTERS.test(policy)) throw new Error("CSP contains characters that cannot be sent in a header")
  return policy
}
