import { isSyntheticKind, synthesise } from "./synthetic"

const TOKEN = /\{\{\s*([a-z]+):([a-zA-Z0-9_#.-]+)\s*\}\}/g

export type RenderScope = {
  readonly models: Readonly<Record<string, string>>
  readonly captures: Map<string, string>
  readonly synthetic: Map<string, string>
  readonly bound: Map<string, string>
  readonly secrets: Map<string, string>
}

export function newScope(models: Readonly<Record<string, string>>): RenderScope {
  return { models, captures: new Map(), synthetic: new Map(), bound: new Map(), secrets: new Map() }
}

export const BOUND_NAMESPACES = ["principal", "fake", "owner", "engine"] as const

export function bind(
  scope: RenderScope,
  namespace: (typeof BOUND_NAMESPACES)[number],
  name: string,
  value: string,
): void {
  scope.bound.set(`${namespace}:${name}`, value)
}

export function bindSecret(
  scope: RenderScope,
  namespace: (typeof BOUND_NAMESPACES)[number],
  name: string,
  value: string,
): void {
  bind(scope, namespace, name, value)
  scope.secrets.set(`${namespace}:${name}`, value)
}

export function rememberSecret(scope: RenderScope, label: string, value: string): void {
  scope.secrets.set(label, value)
}

function syntheticValue(scope: RenderScope, name: string): string {
  const existing = scope.synthetic.get(name)
  if (existing !== undefined) return existing
  const kind = name.split("#")[0] ?? ""
  if (!isSyntheticKind(kind)) throw new Error(`unknown synthetic kind "${kind}"`)
  const value = synthesise(kind)
  scope.synthetic.set(name, value)
  return value
}

function modelValue(scope: RenderScope, name: string): string {
  const [alias = "", field] = name.split(".", 2)
  const ref = scope.models[alias]
  if (ref === undefined) throw new Error(`unknown model alias "${alias}"`)
  if (field === undefined) return ref
  const split = ref.indexOf(":")
  if (field === "providerId") return ref.slice(0, split)
  if (field === "modelId") return ref.slice(split + 1)
  throw new Error(`unknown model field "${field}"`)
}

function resolve(scope: RenderScope, namespace: string, name: string): string {
  if (namespace === "synthetic") return syntheticValue(scope, name)
  if (namespace === "model") return modelValue(scope, name)
  if (namespace === "capture") {
    const captured = scope.captures.get(name)
    if (captured === undefined) throw new Error(`nothing was captured as "${name}"`)
    return captured
  }
  if (namespace === "principal" || namespace === "fake" || namespace === "owner" || namespace === "engine") {
    const value = scope.bound.get(`${namespace}:${name}`)
    if (value === undefined) throw new Error(`nothing is known as ${namespace}:${name}`)
    return value
  }
  throw new Error(`unknown template namespace "${namespace}"`)
}

export function renderText(text: string, scope: RenderScope): string {
  return text.replace(TOKEN, (_match, namespace: string, name: string) => resolve(scope, namespace, name))
}

export function renderValue(value: unknown, scope: RenderScope): unknown {
  if (typeof value === "string") return renderText(value, scope)
  if (Array.isArray(value)) return value.map((item) => renderValue(item, scope))
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderValue(item, scope)]))
  }
  return value
}

export function secretValues(scope: RenderScope): string[] {
  return [...scope.synthetic.values()]
}
