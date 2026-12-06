import type { Timestamp } from "@ellmgate-ai/sdk"

type TreeNode = {
  id: string
  parentId?: string
}

type ListedSession = TreeNode & {
  archivedAt?: Timestamp
}

export const subtreeIds = (nodes: readonly TreeNode[], rootId: string): ReadonlySet<string> => {
  const childrenOf = nodes.reduce((acc, node) => {
    if (!node.parentId) return acc
    const siblings = acc.get(node.parentId) ?? []
    return new Map(acc).set(node.parentId, [...siblings, node.id])
  }, new Map<string, string[]>())

  const found = new Set<string>([rootId])
  const frontier = [rootId]
  for (let cursor = 0; cursor < frontier.length; cursor++) {
    for (const child of childrenOf.get(frontier[cursor]) ?? []) {
      if (found.has(child)) continue
      found.add(child)
      frontier.push(child)
    }
  }
  return found
}

export const withoutSubtree = <T extends TreeNode>(nodes: readonly T[], rootId: string): T[] => {
  const doomed = subtreeIds(nodes, rootId)
  return nodes.filter((node) => !doomed.has(node.id))
}

export const neighbourOf = <T extends TreeNode>(list: readonly T[], id: string): T | undefined => {
  const position = list.findIndex((item) => item.id === id)
  if (position < 0) return undefined
  return list[position + 1] ?? list[position - 1]
}

export const rootSessionsOnly = <T extends ListedSession>(list: readonly T[]): T[] =>
  list.filter((item) => !item.parentId && !item.archivedAt)

export const landingAfterRemoval = (input: {
  directory: string | undefined
  parentId?: string
  neighbourID?: string
}): string => {
  const base = `/${input.directory}/session`
  const target = input.parentId ?? input.neighbourID
  return target ? `${base}/${target}` : base
}
