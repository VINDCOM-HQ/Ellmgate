export type XmlNode = XmlElement | string

export interface XmlElement {
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: readonly XmlNode[]
}

interface OpenElement {
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: XmlNode[]
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const NAME = "[A-Za-z_][A-Za-z0-9_.:-]*"
const START_TAG = new RegExp(`<(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>`, "y")
const ATTRIBUTE = new RegExp(`(${NAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, "g")
const END_TAG = new RegExp(`</(${NAME})\\s*>`, "y")

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);|&/g, (match, entity: string | undefined) => {
    if (entity === undefined) throw new Error("Unescaped ampersand in XML text")
    if (entity.startsWith("#x")) return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
    if (entity.startsWith("#")) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
    const named = NAMED_ENTITIES[entity]
    if (named === undefined) throw new Error(`Unknown XML entity ${match}`)
    return named
  })
}

function parseAttributes(source: string): Record<string, string> {
  return [...source.matchAll(ATTRIBUTE)].reduce<Record<string, string>>((attributes, match) => {
    const name = match[1] ?? ""
    if (name in attributes) throw new Error(`Duplicate XML attribute ${name}`)
    return { ...attributes, [name]: decodeEntities(match[2] ?? match[3] ?? "") }
  }, {})
}

function skipPast(source: string, index: number, terminator: string): number {
  const end = source.indexOf(terminator, index)
  if (end < 0) throw new Error(`Unterminated XML construct at offset ${index}`)
  return end + terminator.length
}

function seal(element: OpenElement): XmlElement {
  return { name: element.name, attributes: element.attributes, children: [...element.children] }
}

export function parseXml(source: string): XmlElement {
  const stack: OpenElement[] = []
  const roots: XmlElement[] = []
  const attach = (node: XmlNode) => {
    const parent = stack.at(-1)
    if (parent) return parent.children.push(node)
    if (typeof node === "string") {
      if (node.trim() !== "") throw new Error("Text outside the XML root element")
      return
    }
    roots.push(node)
  }
  let index = source.startsWith("﻿") ? 1 : 0
  while (index < source.length) {
    if (source.startsWith("<?", index)) {
      index = skipPast(source, index, "?>")
      continue
    }
    if (source.startsWith("<!--", index)) {
      index = skipPast(source, index, "-->")
      continue
    }
    if (source.startsWith("<!DOCTYPE", index)) {
      index = skipPast(source, index, ">")
      continue
    }
    if (source.startsWith("<![CDATA[", index)) {
      const end = skipPast(source, index, "]]>")
      attach(source.slice(index + 9, end - 3))
      index = end
      continue
    }
    if (source.startsWith("</", index)) {
      END_TAG.lastIndex = index
      const match = END_TAG.exec(source)
      const open = stack.pop()
      if (!match || !open || open.name !== match[1]) throw new Error(`Mismatched XML end tag at offset ${index}`)
      attach(seal(open))
      index = END_TAG.lastIndex
      continue
    }
    if (source[index] === "<") {
      START_TAG.lastIndex = index
      const match = START_TAG.exec(source)
      if (!match) throw new Error(`Malformed XML start tag at offset ${index}`)
      const element: OpenElement = { name: match[1] ?? "", attributes: parseAttributes(match[2] ?? ""), children: [] }
      if (match[3] === "/") attach(seal(element))
      else stack.push(element)
      index = START_TAG.lastIndex
      continue
    }
    const next = source.indexOf("<", index)
    const end = next < 0 ? source.length : next
    attach(decodeEntities(source.slice(index, end)))
    index = end
  }
  if (stack.length > 0) throw new Error(`Unclosed XML element ${stack.at(-1)?.name}`)
  const [root, ...rest] = roots
  if (!root || rest.length > 0) throw new Error("XML document must have exactly one root element")
  return root
}

export function elements(parent: XmlElement, name?: string): readonly XmlElement[] {
  return parent.children.filter(
    (node): node is XmlElement => typeof node !== "string" && (name === undefined || node.name === name),
  )
}

export function only(parent: XmlElement, name: string): XmlElement {
  const found = elements(parent, name)
  if (found.length !== 1) throw new Error(`Expected exactly one <${name}> in <${parent.name}>, found ${found.length}`)
  return found[0] as XmlElement
}

export function descendants(root: XmlElement, name: string): readonly XmlElement[] {
  return elements(root).flatMap((child) => [...(child.name === name ? [child] : []), ...descendants(child, name)])
}

export function textOf(element: XmlElement): string {
  return element.children.map((node) => (typeof node === "string" ? node : textOf(node))).join("")
}

export function ancestry(root: XmlElement, target: XmlElement): readonly XmlElement[] {
  if (root === target) return [root]
  for (const child of elements(root)) {
    const path = ancestry(child, target)
    if (path.length > 0) return [root, ...path]
  }
  return []
}
