export interface PackEntry {
  readonly hash: bigint
  readonly categories: number
  readonly exact: boolean
}

export interface CategoryPack {
  readonly categoryIds: readonly string[]
  readonly entryCount: number
  lookupMask(host: string): number
  lookupMaskWhere(host: string, include: (suffix: string) => boolean): number
  lookup(host: string): string[]
  categoriesOf(mask: number): string[]
  maskOf(categoryIds: readonly string[]): number
  entries(): Generator<PackEntry>
}

export interface HostCategorisation {
  readonly host: string | null
  readonly categories: readonly string[]
  readonly safetyNet: boolean
}
