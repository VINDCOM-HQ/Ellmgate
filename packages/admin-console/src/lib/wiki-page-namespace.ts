export const WIKI_PAGE_NAMESPACE = "/wiki/page"

export function wikiPageHref(pageSlug: string): string {
  return `${WIKI_PAGE_NAMESPACE}/${encodeURIComponent(pageSlug)}`
}

export function legacyWikiPageRedirectTarget(pageSlug: string, search: string = ""): string {
  return `${wikiPageHref(pageSlug)}${search}`
}
