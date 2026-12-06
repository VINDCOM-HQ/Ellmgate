export interface MarkupAttribute {
  readonly type: string
  readonly name?: string
  readonly value?: unknown
}

export interface MarkupNode {
  readonly type: string
  readonly tagName?: string
  readonly properties?: Readonly<Record<string, unknown>>
  readonly attributes?: readonly MarkupAttribute[]
  readonly children?: readonly MarkupNode[]
}

const PATH_AND_SUFFIX = /^([^?#]*)(.*)$/s
const JSX_ELEMENTS: ReadonlySet<string> = new Set(["mdxJsxFlowElement", "mdxJsxTextElement"])

export function withTrailingSlash(href: string): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href
  const [, pathPart = "", suffix = ""] = PATH_AND_SUFFIX.exec(href) ?? []
  if (pathPart.endsWith("/")) return href
  const lastSegment = pathPart.slice(pathPart.lastIndexOf("/") + 1)
  if (lastSegment.includes(".")) return href
  return `${pathPart}/${suffix}`
}

function rewriteProperties(node: MarkupNode): MarkupNode {
  const href = node.properties?.href
  if (node.tagName !== "a" || typeof href !== "string") return node
  return { ...node, properties: { ...node.properties, href: withTrailingSlash(href) } }
}

function rewriteAttributes(node: MarkupNode): MarkupNode {
  if (!JSX_ELEMENTS.has(node.type) || node.attributes === undefined) return node
  return {
    ...node,
    attributes: node.attributes.map((attribute) =>
      attribute.type === "mdxJsxAttribute" && attribute.name === "href" && typeof attribute.value === "string"
        ? { ...attribute, value: withTrailingSlash(attribute.value) }
        : attribute,
    ),
  }
}

export function rewriteInternalLinks(node: MarkupNode): MarkupNode {
  const rewritten = rewriteAttributes(rewriteProperties(node))
  if (rewritten.children === undefined) return rewritten
  return { ...rewritten, children: rewritten.children.map(rewriteInternalLinks) }
}

export function rehypeTrailingSlash(): (tree: MarkupNode) => MarkupNode {
  return rewriteInternalLinks
}
