import type { GatewayMessage } from "@/api/gateway-client"

export const ROOT_KEY = "__root__"

export type BranchNav = { index: number; count: number; siblings: string[] }

export type BranchModel = {
  pathIds: string[]
  nav: Map<string, BranchNav>
  children: Map<string, GatewayMessage[]>
}

export function buildChildrenMap(messages: GatewayMessage[]): Map<string, GatewayMessage[]> {
  const byParent = new Map<string, GatewayMessage[]>()
  for (const m of messages) {
    const key = m.parentId ?? ROOT_KEY
    const list = byParent.get(key)
    if (list) list.push(m)
    else byParent.set(key, [m])
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => {
      const t = (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0)
      if (t !== 0) return t
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
  }
  return byParent
}

export function deepestDescendant(startId: string, children: Map<string, GatewayMessage[]>): string {
  let cur = startId
  for (let i = 0; i < 10000; i++) {
    const kids = children.get(cur)
    if (!kids || kids.length === 0) return cur
    cur = kids[kids.length - 1]!.id
  }
  return cur
}

export function buildBranchModel(messages: GatewayMessage[], activeLeafId: string | null): BranchModel {
  const children = buildChildrenMap(messages)
  const byId = new Map(messages.map((m) => [m.id, m]))

  let leaf: string | null = activeLeafId && byId.has(activeLeafId) ? activeLeafId : null
  if (!leaf) {
    const roots = children.get(ROOT_KEY)
    if (roots && roots.length > 0) leaf = deepestDescendant(roots[roots.length - 1]!.id, children)
  }

  const pathIds: string[] = []
  const nav = new Map<string, BranchNav>()
  let cur: string | null = leaf
  const seen = new Set<string>()
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const node = byId.get(cur)
    if (!node) break
    pathIds.push(cur)
    const siblings = children.get(node.parentId ?? ROOT_KEY) ?? []
    if (siblings.length > 1) {
      nav.set(cur, {
        index: siblings.findIndex((s) => s.id === cur),
        count: siblings.length,
        siblings: siblings.map((s) => s.id),
      })
    }
    cur = node.parentId
  }
  pathIds.reverse()
  return { pathIds, nav, children }
}
