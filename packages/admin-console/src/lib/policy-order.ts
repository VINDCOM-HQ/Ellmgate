import { isAttachmentType } from "./attachment-policy"
import { isContentFilterType } from "./content-filter-form"

export type OrderedPolicy = {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly priority: number
}

export function isPriorityOrdered(type: string): boolean {
  return !isContentFilterType(type) && !isAttachmentType(type)
}

export function nextFreePriority(taken: readonly number[], from = 0): number {
  const used = new Set(taken)
  const start = Math.max(0, from)
  return Array.from({ length: used.size + 1 }, (_, offset) => start + offset).find((value) => !used.has(value)) ?? start
}

export function nextPriorityAfter(policies: readonly OrderedPolicy[]): number {
  const ordered = policies.filter((policy) => isPriorityOrdered(policy.type)).map((policy) => policy.priority)
  return ordered.length === 0 ? 0 : Math.max(...ordered) + 1
}

export function precedenceOrder<T extends OrderedPolicy>(policies: readonly T[]): T[] {
  return policies
    .filter((policy) => isPriorityOrdered(policy.type))
    .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))
}

export function displayOrder<T extends OrderedPolicy>(policies: readonly T[]): T[] {
  const unordered = policies
    .filter((policy) => !isPriorityOrdered(policy.type))
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...precedenceOrder(policies), ...unordered]
}

export function movedTo(ids: readonly string[], from: number, to: number): string[] {
  if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return [...ids]
  const moving = ids[from]
  if (moving === undefined) return [...ids]
  const rest = ids.filter((_, index) => index !== from)
  return [...rest.slice(0, to), moving, ...rest.slice(to)]
}

export function assignPriorities(
  current: readonly { readonly id: string; readonly priority: number }[],
  order: readonly string[],
): { readonly id: string; readonly from: number; readonly to: number }[] {
  const values = current.map((policy) => policy.priority).sort((a, b) => b - a)
  const before = new Map(current.map((policy) => [policy.id, policy.priority]))
  return order.flatMap((id, index) => {
    const from = before.get(id)
    const to = values[index]
    return from === undefined || to === undefined || from === to ? [] : [{ id, from, to }]
  })
}

export function sameMembers(current: readonly string[], order: readonly string[]): boolean {
  const known = new Set(current)
  return order.length === current.length && new Set(order).size === order.length && order.every((id) => known.has(id))
}
