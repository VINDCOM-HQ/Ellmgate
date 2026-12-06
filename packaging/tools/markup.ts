export type MarkupAttributes = Readonly<Record<string, string>>
export type TagEnd = ">" | "/>" | " />"

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
])

export function escapeMarkup(value: string): string {
  return [...value].map((character) => ESCAPES.get(character) ?? character).join("")
}

export function tagOpening(name: string, attributes: MarkupAttributes = {}): string {
  const pairs = Object.entries(attributes).map(([key, value]) => " " + key + '="' + escapeMarkup(value) + '"')
  return "<" + name + pairs.join("")
}

export function startTag(name: string, attributes: MarkupAttributes = {}, end: TagEnd = ">"): string {
  return tagOpening(name, attributes) + end
}

export function endTag(name: string): string {
  return "</" + name + ">"
}

export function textElement(name: string, attributes: MarkupAttributes, text: string): string {
  return startTag(name, attributes) + escapeMarkup(text) + endTag(name)
}

const WHITESPACE: ReadonlySet<string> = new Set([" ", "\t", "\n", "\r"])

export function tagEndIndex(source: string, start: number): number {
  const quote = '"'
  let quoted = false
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]
    if (character === quote) quoted = !quoted
    else if (character === ">" && !quoted) return index
  }
  return -1
}

function tagFrom(source: string, start: number): string {
  const end = start < 0 ? -1 : tagEndIndex(source, start)
  return end < 0 ? "" : source.slice(start, end + 1)
}

export function firstTag(source: string, name: string): string {
  const opening = "<" + name
  const starts = [...WHITESPACE].map((space) => source.indexOf(opening + space)).filter((index) => index >= 0)
  return starts.length === 0 ? "" : tagFrom(source, Math.min(...starts))
}

export function tagStartingWith(source: string, opening: string): string {
  return tagFrom(source, source.indexOf(opening))
}

function attributeIndex(tag: string, marker: string, from: number): number {
  const index = tag.indexOf(marker, from)
  if (index < 0) return -1
  return WHITESPACE.has(tag[index - 1] ?? "") ? index : attributeIndex(tag, marker, index + 1)
}

export function attributeOf(tag: string, name: string): string | undefined {
  const marker = name + '="'
  const start = attributeIndex(tag, marker, 0)
  if (start < 0) return undefined
  const valueStart = start + marker.length
  const valueEnd = tag.indexOf('"', valueStart)
  return valueEnd < 0 ? undefined : tag.slice(valueStart, valueEnd)
}

export function elementAt(source: string, opening: string, name: string): string {
  const start = source.indexOf(opening)
  const tag = tagFrom(source, start)
  if (tag === "" || tag.endsWith("/>")) return tag
  const closing = endTag(name)
  const close = source.indexOf(closing, start + tag.length)
  return close < 0 ? "" : source.slice(start, close + closing.length)
}
