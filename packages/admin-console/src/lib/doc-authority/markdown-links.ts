import { posix } from "node:path"

const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)]+)\)/g
const SKIP_SCHEMES = ["http://", "https://", "mailto:", "#"]

export function extractMarkdownLinks(content: string): string[] {
  const links: string[] = []
  for (const match of content.matchAll(MARKDOWN_LINK_RE)) {
    const target = match[1]?.trim()
    if (!target || SKIP_SCHEMES.some((scheme) => target.startsWith(scheme))) continue
    const withoutAnchor = target.split("#")[0]?.trim() ?? ""
    if (withoutAnchor.length === 0) continue
    links.push(withoutAnchor)
  }
  return links
}

export function resolveMarkdownLink(fromFile: string, linkTarget: string): string {
  const baseDir = posix.dirname(fromFile.replaceAll("\\", "/"))
  return posix.normalize(posix.join(baseDir, linkTarget))
}

export function isExternalOrAnchorLink(linkTarget: string): boolean {
  return SKIP_SCHEMES.some((scheme) => linkTarget.startsWith(scheme))
}
