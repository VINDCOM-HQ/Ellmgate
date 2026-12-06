export type JsonLd = Readonly<Record<string, unknown>>

export interface HeadEntry {
  readonly tag: string
  readonly attrs?: Readonly<Record<string, string | boolean | undefined>>
  readonly content?: string
}

export interface DocsSite {
  readonly url: string
  readonly homeUrl: string
  readonly companyUrl: string
  readonly linkedin: string
}

export const DOCS_SITE_TITLE = "Ellmgate Docs"
const BRAND = "Ellmgate"
const MAX_TITLE_LENGTH = 60
const SECTIONS_WITHOUT_TITLE: ReadonlySet<string> = new Set(["Start Here"])
const SECTIONS_NAMED_BY_SUBGROUP: ReadonlySet<string> = new Set(["Apps"])
const SCHEMA_CONTEXT = "https://schema.org"
const UNSAFE_SCRIPT_CHARACTERS = new RegExp(`[<>&${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, "g")

function escapeCharacter(character: string): string {
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
}

export function serialiseJsonLd(value: JsonLd): string {
  return JSON.stringify(value).replace(UNSAFE_SCRIPT_CHARACTERS, escapeCharacter)
}

export function titleSection(trail: readonly string[]): string | undefined {
  const [top, subgroup] = trail
  if (top === undefined || SECTIONS_WITHOUT_TITLE.has(top)) return undefined
  return SECTIONS_NAMED_BY_SUBGROUP.has(top) && subgroup !== undefined ? subgroup : top
}

function withSiteTitle(title: string): string {
  return title.includes(BRAND) ? title : `${title} | ${DOCS_SITE_TITLE}`
}

export function docsPageTitle(pageTitle: string, trail: readonly string[]): string {
  const section = titleSection(trail)
  if (section === undefined || pageTitle.toLowerCase().includes(section.toLowerCase())) return withSiteTitle(pageTitle)
  const withSection = withSiteTitle(`${pageTitle} - ${section}`)
  return withSection.length <= MAX_TITLE_LENGTH ? withSection : withSiteTitle(pageTitle)
}

export function isNoindex(head: readonly HeadEntry[]): boolean {
  return head.some(
    (entry) =>
      entry.tag === "meta" &&
      entry.attrs?.name === "robots" &&
      typeof entry.attrs.content === "string" &&
      entry.attrs.content.includes("noindex"),
  )
}

function publisher(site: DocsSite): JsonLd {
  return {
    "@type": "Organization",
    "@id": `${site.url}/#publisher`,
    name: "VINDCOM",
    url: site.companyUrl,
    sameAs: [site.linkedin],
  }
}

export function docsHomeJsonLd(site: DocsSite): JsonLd {
  return {
    "@context": SCHEMA_CONTEXT,
    "@graph": [
      publisher(site),
      {
        "@type": "WebSite",
        "@id": `${site.url}/#website`,
        name: DOCS_SITE_TITLE,
        url: `${site.url}/`,
        inLanguage: "en-AU",
        publisher: { "@id": `${site.url}/#publisher` },
        about: { "@type": "SoftwareApplication", "@id": `${site.homeUrl}/#software`, name: BRAND, url: `${site.homeUrl}/` },
      },
    ],
  }
}

export function breadcrumbJsonLd(site: DocsSite, pageTitle: string, pageUrl: string): JsonLd {
  return {
    "@context": SCHEMA_CONTEXT,
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: DOCS_SITE_TITLE, item: `${site.url}/` },
      { "@type": "ListItem", position: 2, name: pageTitle, item: pageUrl },
    ],
  }
}

export function pageStructuredData(site: DocsSite, pageTitle: string, pageUrl: string): JsonLd {
  return pageUrl === `${site.url}/` ? docsHomeJsonLd(site) : breadcrumbJsonLd(site, pageTitle, pageUrl)
}

export function canonicalUrl(head: readonly HeadEntry[]): string | undefined {
  const href = head.find((entry) => entry.tag === "link" && entry.attrs?.rel === "canonical")?.attrs?.href
  return typeof href === "string" ? href : undefined
}

function socialContent(property: unknown, current: string | boolean | undefined, title: string, home: boolean) {
  if (property === "og:title") return title
  if (property === "og:locale" && typeof current === "string") return current.replace("-", "_")
  if (property === "og:type" && home) return "website"
  return current
}

function withDocsTitles(entry: HeadEntry, title: string, home: boolean): HeadEntry {
  if (entry.tag === "title") return { ...entry, content: title }
  if (entry.tag !== "meta" || entry.attrs === undefined) return entry
  const content = socialContent(entry.attrs.property, entry.attrs.content, title, home)
  return content === entry.attrs.content ? entry : { ...entry, attrs: { ...entry.attrs, content } }
}

export function withSearchMetadata(
  head: readonly HeadEntry[],
  site: DocsSite,
  page: { readonly title: string; readonly trail: readonly string[] },
): readonly HeadEntry[] {
  const title = docsPageTitle(page.title, page.trail)
  const url = canonicalUrl(head)
  const titled = head.map((entry) => withDocsTitles(entry, title, url === `${site.url}/`))
  if (url === undefined || isNoindex(head)) return titled
  const data = serialiseJsonLd(pageStructuredData(site, page.title, url))
  return [...titled, { tag: "script", attrs: { type: "application/ld+json" }, content: data }]
}
