import type { GuardConfig } from "./config"
import { baseName, extensionOf, languageOf, type Language } from "./language"
import { dockerfileCommentSpans } from "./lex/dockerfile-lexer"
import { powershellCommentSpans } from "./lex/powershell-lexer"
import { rpmSpecCommentSpans } from "./lex/rpm-spec-lexer"
import { lexRust, type RustLex } from "./lex/rust-lexer"
import { shellCommentSpans } from "./lex/shell-lexer"
import type { CommentSpan } from "./lex/span"
import { sqlCommentSpans } from "./lex/sql-lexer"
import { parseSvelteView, type SvelteView } from "./lex/svelte"
import { tomlCommentSpans } from "./lex/toml-lexer"
import { tsCommentSpans } from "./lex/ts-comments"
import { yamlFileCommentSpans } from "./lex/workflow-run"
import type { ScanFile } from "./types"

export type AnalyzedFile = ScanFile & {
  readonly language: Language
  readonly isText: boolean
  readonly isTest: boolean
  readonly isGenerated: boolean
  readonly text: string
  readonly lineOf: (offset: number) => number
  readonly lineCount: () => number
  readonly lines: () => readonly string[]
  readonly comments: () => readonly CommentSpan[] | null
  readonly svelte: () => SvelteView | null
  readonly rust: () => RustLex | null
}

const SNIFF_BYTES = 8000

function hasNul(bytes: Uint8Array): boolean {
  return bytes.subarray(0, SNIFF_BYTES).includes(0)
}

export function isTextFile(path: string, bytes: Uint8Array, config: GuardConfig): boolean {
  if (config.textExtensions.includes(extensionOf(path))) return true
  if (config.textNames.includes(baseName(path))) return true
  if (languageOf(path) !== "other") return true
  return !hasNul(bytes)
}

export function isKnownTextPath(path: string, config: GuardConfig): boolean {
  return (
    config.textExtensions.includes(extensionOf(path)) ||
    config.textNames.includes(baseName(path)) ||
    languageOf(path) !== "other"
  )
}

function memo<T>(compute: () => T): () => T {
  const cell: { done: boolean; value: T | undefined } = { done: false, value: undefined }
  return () => {
    if (!cell.done) {
      cell.value = compute()
      cell.done = true
    }
    return cell.value as T
  }
}

function lineStartsOf(text: string): number[] {
  const starts = [0]
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) starts.push(index + 1)
  return starts
}

function lineLookup(starts: () => readonly number[]): (offset: number) => number {
  return (offset) => {
    const table = starts()
    let low = 0
    let high = table.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if ((table[mid] ?? 0) <= offset) low = mid
      else high = mid - 1
    }
    return low + 1
  }
}

const decoder = new TextDecoder("utf-8", { fatal: false })

const HASH_COMMENT_LEXERS: ReadonlyMap<Language, (text: string, path: string) => readonly CommentSpan[]> = new Map<
  Language,
  (text: string, path: string) => readonly CommentSpan[]
>([
  ["shell", shellCommentSpans],
  ["powershell", powershellCommentSpans],
  ["toml", tomlCommentSpans],
  ["dockerfile", dockerfileCommentSpans],
  ["yaml", yamlFileCommentSpans],
  ["rpmspec", rpmSpecCommentSpans],
])

function firstLineOf(bytes: Uint8Array): string {
  const head = decoder.decode(bytes.subarray(0, 256))
  const newline = head.indexOf("\n")
  return newline === -1 ? head : head.slice(0, newline)
}

export function analyze(file: ScanFile, config: GuardConfig): AnalyzedFile {
  const language = languageOf(file.path, firstLineOf(file.bytes))
  const isText = !file.truncated && isTextFile(file.path, file.bytes, config)
  const text = isText ? decoder.decode(file.bytes) : ""
  const starts = memo(() => lineStartsOf(text))
  const svelte = memo(() => (language === "svelte" && isText ? parseSvelteView(text) : null))
  const rust = memo(() => (language === "rust" && isText ? lexRust(text) : null))
  const comments = memo((): readonly CommentSpan[] | null => {
    if (!isText) return null
    if (language === "ts") return tsCommentSpans(text, file.path)
    if (language === "svelte") return svelte()?.comments ?? null
    if (language === "rust") return rust()?.comments ?? null
    if (language === "sql") return sqlCommentSpans(text)
    return HASH_COMMENT_LEXERS.get(language)?.(text, file.path) ?? null
  })
  return {
    ...file,
    language,
    isText,
    isTest: config.isTestPath(file.path),
    isGenerated: config.isGeneratedPath(file.path),
    text,
    lineOf: lineLookup(starts),
    lineCount: () => (text.length === 0 ? 0 : starts().length - (text.endsWith("\n") ? 1 : 0)),
    lines: memo(() => text.split("\n")),
    comments,
    svelte,
    rust,
  }
}
