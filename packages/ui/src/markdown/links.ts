const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto", "tel"])
const SCHEME = /^([a-z][a-z0-9+.-]*):/i
const BLOCKED = "#"

export function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

export function safeHref(raw: unknown): string {
  if (typeof raw !== "string") return BLOCKED
  const href = raw.trim()
  if (!href) return BLOCKED
  if (href.startsWith("#")) return href
  if (href.startsWith("/")) return href.startsWith("//") ? BLOCKED : href
  const scheme = SCHEME.exec(href)?.[1]?.toLowerCase()
  return scheme && ALLOWED_SCHEMES.has(scheme) ? href : BLOCKED
}

export function externalLinkHtml(href: string, text: string, title?: string | null): string {
  const titled = title ? ` title="${escapeAttribute(title)}"` : ""
  return `<a href="${escapeAttribute(safeHref(href))}"${titled} class="external-link" target="_blank" rel="noopener noreferrer">${text}</a>`
}
