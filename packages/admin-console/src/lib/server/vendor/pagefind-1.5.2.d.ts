export type PagefindFragment = {
  meta?: { title?: string }
  url?: string
  excerpt?: string
}

export type PagefindSearch = {
  results: Array<{ data: () => Promise<PagefindFragment> }>
}

export type PagefindInstance = {
  init: () => Promise<void>
  search: (term: string) => Promise<PagefindSearch>
}

export function createInstance(options: { basePath: string; language: string }): PagefindInstance
