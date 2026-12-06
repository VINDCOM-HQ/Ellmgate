export type ProviderGroup = { heading: string; entries: ReadonlyArray<{ provider: { name: string } }> }

const rankIn = (featured: readonly string[], id: string) => {
  const index = featured.indexOf(id)
  return index < 0 ? Number.POSITIVE_INFINITY : index
}

export function compareProviderGroups(featured: readonly string[]) {
  return (left: ProviderGroup, right: ProviderGroup) => {
    const leftRank = rankIn(featured, left.heading)
    const rightRank = rankIn(featured, right.heading)
    if (leftRank !== rightRank) return leftRank < rightRank ? -1 : 1
    if (Number.isFinite(leftRank)) return 0
    const leftName = left.entries[0]?.provider.name ?? ""
    const rightName = right.entries[0]?.provider.name ?? ""
    return leftName.localeCompare(rightName)
  }
}
