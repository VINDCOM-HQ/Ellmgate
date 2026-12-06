import { parse } from "svelte/compiler"
import { spanOf, uniqueSpans, type CommentSpan } from "./span"
import { tsCommentSpans } from "./ts-comments"

export type SvelteScript = { readonly start: number; readonly end: number; readonly typescript: boolean }

export type SvelteView = {
  readonly comments: readonly CommentSpan[]
  readonly scripts: readonly SvelteScript[]
  readonly htmlTags: readonly number[]
  readonly parsed: boolean
}

type Positioned = { readonly type: string; readonly start: number; readonly end: number }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isPositioned(value: unknown): value is Positioned {
  return (
    isRecord(value) &&
    typeof value.type === "string" &&
    typeof value.start === "number" &&
    typeof value.end === "number"
  )
}

function collectNodes(root: unknown, wanted: ReadonlySet<string>): Positioned[] {
  const found: Positioned[] = []
  const stack: unknown[] = [root]
  const seen = new Set<unknown>()
  while (stack.length > 0) {
    const value = stack.pop()
    if (!isRecord(value) || seen.has(value)) continue
    seen.add(value)
    if (isPositioned(value) && wanted.has(value.type)) found.push(value)
    stack.push(...Object.values(value))
  }
  return found
}

function scriptOf(source: string, node: unknown): SvelteScript[] {
  if (!isRecord(node) || !isRecord(node.content)) return []
  const content = node.content
  if (typeof content.start !== "number" || typeof content.end !== "number") return []
  const opening = source.slice(typeof node.start === "number" ? node.start : 0, content.start)
  return [{ start: content.start, end: content.end, typescript: /lang\s*=\s*["']ts["']/.test(opening) }]
}

function cssComments(source: string, css: unknown): CommentSpan[] {
  if (!isRecord(css) || !isRecord(css.content)) return []
  const { start, styles } = css.content
  if (typeof start !== "number" || typeof styles !== "string") return []
  return [...styles.matchAll(/\/\*[\s\S]*?\*\//g)].map((match) =>
    spanOf(source, start + (match.index ?? 0), start + (match.index ?? 0) + match[0].length),
  )
}

const SCRIPT_BLOCK = /(<script\b[^>]*>)([\s\S]*?)<\/script>/g
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/g

function fallbackView(source: string): SvelteView {
  const scripts = [...source.matchAll(SCRIPT_BLOCK)].map((match) => {
    const start = (match.index ?? 0) + (match[1] ?? "").length
    return { start, end: start + (match[2] ?? "").length, typescript: /lang\s*=\s*["']ts["']/.test(match[1] ?? "") }
  })
  const markup = [...source.matchAll(/<!--[\s\S]*?-->/g)].map((match) =>
    spanOf(source, match.index ?? 0, (match.index ?? 0) + match[0].length),
  )
  const styles = [...source.matchAll(STYLE_BLOCK)].flatMap((match) =>
    [...(match[0] ?? "").matchAll(/\/\*[\s\S]*?\*\//g)].map((inner) => {
      const start = (match.index ?? 0) + (inner.index ?? 0)
      return spanOf(source, start, start + inner[0].length)
    }),
  )
  const scriptComments = scripts.flatMap((script) =>
    tsCommentSpans(source.slice(script.start, script.end), script.typescript ? "script.ts" : "script.js").map((span) =>
      spanOf(source, script.start + span.start, script.start + span.end),
    ),
  )
  const htmlTags = [...source.matchAll(/\{@html\s/g)].map((match) => match.index ?? 0)
  return { comments: uniqueSpans([...scriptComments, ...markup, ...styles]), scripts, htmlTags, parsed: false }
}

export function parseSvelteView(source: string): SvelteView {
  try {
    const ast: unknown = parse(source, { modern: true })
    if (!isRecord(ast)) return fallbackView(source)
    const jsComments = Array.isArray(ast.comments)
      ? ast.comments.filter(isPositioned).map((node) => spanOf(source, node.start, node.end))
      : []
    const nodes = collectNodes(ast.fragment, new Set(["Comment", "HtmlTag"]))
    const htmlComments = nodes
      .filter((node) => node.type === "Comment")
      .map((node) => spanOf(source, node.start, node.end))
    const htmlTags = nodes.filter((node) => node.type === "HtmlTag").map((node) => node.start)
    return {
      comments: uniqueSpans([...jsComments, ...htmlComments, ...cssComments(source, ast.css)]),
      scripts: [...scriptOf(source, ast.instance), ...scriptOf(source, ast.module)],
      htmlTags,
      parsed: true,
    }
  } catch {
    return fallbackView(source)
  }
}
