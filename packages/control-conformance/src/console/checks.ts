import { renderValue, type RenderScope } from "../case/render"
import type { ControlCase } from "../case/schema"
import { pick } from "../stack/console-client"

function shown(value: unknown): string {
  const text = JSON.stringify(value)
  return text === undefined ? "nothing" : text.slice(0, 200)
}

export function matchesSubset(value: unknown, subset: Readonly<Record<string, unknown>>): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  return Object.entries(subset).every(([key, expected]) => {
    const actual = Object.entries(value).find(([name]) => name === key)?.[1]
    if (expected !== null && typeof expected === "object" && !Array.isArray(expected))
      return matchesSubset(actual, Object.fromEntries(Object.entries(expected)))
    return Bun.deepEquals(actual, expected)
  })
}

export function capturedValue(body: unknown, capture: ControlCase.Capture, scope: RenderScope): unknown {
  if (capture.where === undefined) return pick(body, capture.from)
  const list = pick(body, capture.where.in)
  if (!Array.isArray(list)) return undefined
  const wanted = renderValue(capture.where.matches, scope)
  const subset =
    wanted !== null && typeof wanted === "object" && !Array.isArray(wanted)
      ? Object.fromEntries(Object.entries(wanted))
      : {}
  const item = list.find((entry: unknown) => matchesSubset(entry, subset))
  return item === undefined ? undefined : pick(item, capture.from)
}

function capturedWhere(capture: ControlCase.Capture): string {
  return capture.where === undefined
    ? capture.from
    : `${capture.from} of the ${capture.where.in} item matching ${shown(capture.where.matches)}`
}

export function captureInto(
  body: unknown,
  captures: readonly ControlCase.Capture[],
  scope: RenderScope,
  label: string,
): string[] {
  return captures.flatMap((capture) => {
    const value = capturedValue(body, capture, scope)
    if (typeof value !== "string" && typeof value !== "number")
      return [`${label} returned nothing at ${capturedWhere(capture)}`]
    scope.captures.set(capture.as, String(value))
    return []
  })
}

function includesFailure(actual: unknown, needle: string, path: string): string[] {
  if (typeof actual === "string")
    return actual.includes(needle) ? [] : [`body ${path} does not include ${shown(needle)}`]
  if (Array.isArray(actual)) return actual.includes(needle) ? [] : [`body ${path} has no item ${shown(needle)}`]
  return [`body ${path} is ${shown(actual)}, not text or a list`]
}

function checkOne(check: ControlCase.BodyCheck, body: unknown, scope: RenderScope): string[] {
  const actual = pick(body, check.path)
  if (check.exists !== undefined) {
    const present = actual !== undefined && actual !== null
    return present === check.exists ? [] : [`body ${check.path} is ${present ? "present" : "missing"}`]
  }
  if (check.equals !== undefined) {
    const expected = renderValue(check.equals, scope)
    return Bun.deepEquals(actual, expected)
      ? []
      : [`body ${check.path} is ${shown(actual)}, expected ${shown(expected)}`]
  }
  if (check.includes !== undefined)
    return includesFailure(actual, String(renderValue(check.includes, scope)), check.path)
  if (check.length !== undefined) {
    const length = Array.isArray(actual) ? actual.length : typeof actual === "string" ? actual.length : null
    return length === check.length
      ? []
      : [`body ${check.path} has length ${length ?? "none"}, expected ${check.length}`]
  }
  if (check.lacks !== undefined) {
    const subset = renderValue(check.lacks, scope)
    const unwanted = subset !== null && typeof subset === "object" ? Object.fromEntries(Object.entries(subset)) : {}
    if (!Array.isArray(actual)) return [`body ${check.path} is not a list`]
    return actual.some((item) => matchesSubset(item, unwanted))
      ? [`body ${check.path} has an item matching ${shown(unwanted)}`]
      : []
  }
  if (check.contains !== undefined) {
    const subset = renderValue(check.contains, scope)
    const wanted = subset !== null && typeof subset === "object" ? Object.fromEntries(Object.entries(subset)) : {}
    if (!Array.isArray(actual)) return [`body ${check.path} is not a list`]
    return actual.some((item) => matchesSubset(item, wanted))
      ? []
      : [`body ${check.path} has no item matching ${shown(wanted)}`]
  }
  return []
}

export function bodyFailures(checks: readonly ControlCase.BodyCheck[], body: unknown, scope: RenderScope): string[] {
  return checks.flatMap((check) => checkOne(check, body, scope))
}
