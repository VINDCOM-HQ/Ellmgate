import type { CommentSpan } from "./span"

const ACTION_PIN_PREFIX =
  /^\s*(?:-\s+)?uses:\s*["']?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[^@\s"']*)?@[0-9a-f]{40}["']?[ \t]+$/
const ACTION_PIN_ANNOTATION = /^# v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
const YAML_LANGUAGE_SERVER = /^#\s*yaml-language-server:\s*\$schema=\S+$/

export function isShebang(span: CommentSpan): boolean {
  return span.start === 0 && span.text.startsWith("#!")
}

function linePrefix(src: string, offset: number): string {
  return src.slice(src.lastIndexOf("\n", offset - 1) + 1, offset)
}

export function isActionPinAnnotation(span: CommentSpan, src: string): boolean {
  return ACTION_PIN_ANNOTATION.test(span.text) && ACTION_PIN_PREFIX.test(linePrefix(src, span.start))
}

export function isYamlDirective(span: CommentSpan, src: string): boolean {
  const text = span.text.trim()
  if (span.start === 0 && text === "#cloud-config") return true
  if (YAML_LANGUAGE_SERVER.test(text)) return true
  return isActionPinAnnotation(span, src)
}
