export type TemplateContext = Record<string, unknown>

export interface TemplateFilter {
  name: string
  arg?: string
}

export interface Interpolation {
  kind: "interpolation"
  path: string[]
  filters: TemplateFilter[]
}

export interface Literal {
  kind: "literal"
  value: string
}

export type TemplateSegment = Literal | Interpolation

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"])
const PATH_SEGMENT = /^[a-zA-Z0-9_]+$/
const INTERP = /\{\{\s*([^}]*?)\s*\}\}/g

export class TemplateError extends Error {}

const ALLOWED_FILTERS = new Set(["default", "json", "urlencode", "lower", "upper", "trim"])

export function parseTemplate(template: string): TemplateSegment[] {
  const segments: TemplateSegment[] = []
  let lastIndex = 0
  INTERP.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = INTERP.exec(template))) {
    if (match.index > lastIndex) {
      segments.push({ kind: "literal", value: template.slice(lastIndex, match.index) })
    }
    segments.push(parseInterpolation(match[1] ?? ""))
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < template.length) {
    segments.push({ kind: "literal", value: template.slice(lastIndex) })
  }
  return segments
}

function parseInterpolation(body: string): Interpolation {
  const parts = body.split("|").map((p) => p.trim())
  const pathExpr = parts[0]
  if (!pathExpr) throw new TemplateError("empty interpolation")
  const path = pathExpr.split(".").map((seg) => seg.trim())
  for (const seg of path) {
    if (!PATH_SEGMENT.test(seg)) throw new TemplateError(`invalid path segment "${seg}"`)
    if (FORBIDDEN_KEYS.has(seg)) throw new TemplateError(`forbidden path segment "${seg}"`)
  }
  const filters: TemplateFilter[] = []
  for (const raw of parts.slice(1)) {
    const filter = parseFilter(raw)
    if (!ALLOWED_FILTERS.has(filter.name)) throw new TemplateError(`unknown filter "${filter.name}"`)
    filters.push(filter)
  }
  return { kind: "interpolation", path, filters }
}

function parseFilter(raw: string): TemplateFilter {
  const colon = raw.indexOf(":")
  if (colon === -1) return { name: raw.trim() }
  const name = raw.slice(0, colon).trim()
  let arg = raw.slice(colon + 1).trim()
  if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
    arg = arg.slice(1, -1)
  }
  return { name, arg }
}

function resolvePath(context: TemplateContext, path: string[]): unknown {
  let current: unknown = context
  for (const segment of path) {
    if (current === null || current === undefined) return undefined
    if (typeof current !== "object") return undefined
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

function applyFilters(value: unknown, filters: TemplateFilter[]): unknown {
  let current = value
  for (const filter of filters) {
    switch (filter.name) {
      case "default":
        if (current === undefined || current === null || current === "") current = filter.arg ?? ""
        break
      case "json":
        current = JSON.stringify(current ?? null)
        break
      case "urlencode":
        current = encodeURIComponent(scalarToString(current))
        break
      case "lower":
        current = scalarToString(current).toLowerCase()
        break
      case "upper":
        current = scalarToString(current).toUpperCase()
        break
      case "trim":
        current = scalarToString(current).trim()
        break
    }
  }
  return current
}

function scalarToString(value: unknown): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  return JSON.stringify(value)
}

function stripControlChars(value: string): string {
  let out = ""
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) continue
    out += ch
  }
  return out
}

export type RenderMode = "text" | "url" | "header"

export function renderString(template: string, context: TemplateContext, mode: RenderMode = "text"): string {
  const segments = parseTemplate(template)
  let out = ""
  for (const segment of segments) {
    if (segment.kind === "literal") {
      out += segment.value
      continue
    }
    const resolved = applyFilters(resolvePath(context, segment.path), segment.filters)
    out += encodeForMode(scalarToString(resolved), mode, segment)
  }
  return out
}

const TRUSTED_URL_NAMESPACES = new Set(["config"])

function encodeForMode(value: string, mode: RenderMode, segment: Interpolation): string {
  if (mode === "url") {
    const alreadyEncoded = segment.filters.some((f) => f.name === "urlencode")
    const trustedStructure = TRUSTED_URL_NAMESPACES.has(segment.path[0] ?? "")
    return alreadyEncoded || trustedStructure ? value : encodeURIComponent(value)
  }
  if (mode === "header") {
    return stripControlChars(value)
  }
  return value
}

export function renderJson(node: unknown, context: TemplateContext): unknown {
  if (typeof node === "string") {
    const single = singleInterpolation(node)
    if (single) {
      return applyFilters(resolvePath(context, single.path), single.filters) ?? null
    }
    return renderString(node, context, "text")
  }
  if (Array.isArray(node)) {
    return node.map((item) => renderJson(item, context))
  }
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(node)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      out[key] = renderJson(value, context)
    }
    return out
  }
  return node
}

function singleInterpolation(template: string): Interpolation | null {
  const segments = parseTemplate(template)
  const first = segments[0]
  if (segments.length === 1 && first && first.kind === "interpolation") {
    return first
  }
  return null
}
