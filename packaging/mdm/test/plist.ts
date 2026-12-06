import { elements, parseXml, textOf, type XmlElement } from "./xml"

export type PlistValue =
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "integer"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "array"; readonly value: readonly PlistValue[] }
  | { readonly kind: "dict"; readonly value: ReadonlyMap<string, PlistValue> }

function parseDict(element: XmlElement): PlistValue {
  const children = elements(element)
  if (children.length % 2 !== 0) throw new Error("A plist dict needs key and value pairs")
  const entries = Array.from({ length: children.length / 2 }, (_, pair) => {
    const key = children[pair * 2] as XmlElement
    const value = children[pair * 2 + 1] as XmlElement
    if (key.name !== "key") throw new Error(`Expected <key> in plist dict, found <${key.name}>`)
    return [textOf(key), parseValue(value)] as const
  })
  const map = new Map(entries)
  if (map.size !== entries.length) throw new Error("Duplicate key in plist dict")
  return { kind: "dict", value: map }
}

function parseValue(element: XmlElement): PlistValue {
  switch (element.name) {
    case "string":
      return { kind: "string", value: textOf(element) }
    case "integer": {
      const text = textOf(element).trim()
      if (!/^-?[0-9]+$/.test(text)) throw new Error(`Invalid plist integer ${text}`)
      return { kind: "integer", value: Number(text) }
    }
    case "true":
      return { kind: "boolean", value: true }
    case "false":
      return { kind: "boolean", value: false }
    case "array":
      return { kind: "array", value: elements(element).map(parseValue) }
    case "dict":
      return parseDict(element)
    default:
      throw new Error(`Unsupported plist element <${element.name}>`)
  }
}

export function parsePlist(source: string): PlistValue {
  const root = parseXml(source)
  if (root.name !== "plist" || root.attributes.version !== "1.0") throw new Error("Not a plist 1.0 document")
  const [value, ...rest] = elements(root)
  if (!value || rest.length > 0) throw new Error("A plist must hold exactly one value")
  return parseValue(value)
}

export function dictOf(value: PlistValue | undefined): ReadonlyMap<string, PlistValue> {
  if (value?.kind !== "dict") throw new Error("Expected a plist dict")
  return value.value
}

export function stringOf(value: PlistValue | undefined): string {
  if (value?.kind !== "string") throw new Error("Expected a plist string")
  return value.value
}
