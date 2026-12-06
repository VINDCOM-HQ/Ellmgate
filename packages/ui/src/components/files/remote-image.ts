export type ImageAttributeTarget = {
  readonly tagName: string
  getAttribute(name: string): string | null
  removeAttribute(name: string): void
  setAttribute(name: string, value: string): void
}

const INLINE_IMAGE_SOURCE = /^\s*(?:data:image\/|blob:)/i
const WEB_SOURCE = /^\s*(?:https?:)?\/\//i
const IMG_TAG = /<img\b[^>]*>/gi
const MEDIA_TAG = /<(?:source|image|video|audio|input|track)\b[^>]*>/gi
const URL_ATTRIBUTE = /[\s/](?:src|srcset|href|xlink:href|poster|background)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
const REMOTE_STYLE_URL = /url\(\s*['"]?\s*(?:https?:)?\/\//i
const ATTRIBUTE_NAMES = ["src", "srcset", "href", "xlink:href", "poster", "background"] as const
const MEDIA_TAG_NAMES: ReadonlySet<string> = new Set(["img", "source", "image", "video", "audio", "input", "track"])

export const REMOTE_IMAGE_ATTRIBUTE = "data-remote-image"

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function attributeValue(tag: string, name: string): string | null {
  const match = new RegExp(`[\\s/]${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)
  if (!match) return null
  return match[1] ?? match[2] ?? match[3] ?? null
}

export namespace RemoteImage {
  export function isInlineSource(src: string): boolean {
    return INLINE_IMAGE_SOURCE.test(src)
  }

  export function isWebSource(src: string): boolean {
    return WEB_SOURCE.test(src)
  }

  export function hostOf(src: string): string | null {
    if (!isWebSource(src)) return null
    try {
      const trimmed = src.trim()
      const host = new URL(trimmed.startsWith("//") ? `https:${trimmed}` : trimmed).hostname
      return host.length > 0 ? host : null
    } catch {
      return null
    }
  }

  export function placeholderHtml(src: string): string {
    const host = hostOf(src)
    const label = `[image: ${escapeHtml(host ?? "not loaded")}]`
    if (host === null) return `<span ${REMOTE_IMAGE_ATTRIBUTE}="">${label}</span>`
    const trimmed = src.trim()
    const href = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed
    return `<a href="${escapeHtml(href)}" class="external-link" ${REMOTE_IMAGE_ATTRIBUTE}="${escapeHtml(host)}" target="_blank" rel="noopener noreferrer">${label}</a>`
  }

  export function imageHtml(src: string, alt: string, title: string | null | undefined): string {
    if (!isInlineSource(src)) return placeholderHtml(src)
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : ""
    return `<img src="${escapeHtml(src.trim())}" alt="${escapeHtml(alt)}"${titleAttr}>`
  }

  function rewriteImgTag(tag: string): string {
    const src = attributeValue(tag, "src") ?? ""
    const srcset = attributeValue(tag, "srcset")
    if (isInlineSource(src) && srcset === null) return tag
    return placeholderHtml(src)
  }

  function stripMediaUrls(tag: string): string {
    return tag.replace(URL_ATTRIBUTE, (attribute) => {
      const value = attribute.replace(/^[\s/][^=]+=\s*/, "").replace(/^["']|["']$/g, "")
      return isInlineSource(value) ? attribute : ""
    })
  }

  export function neutraliseHtml(html: string): string {
    if (!/<(?:img|source|image|video|audio|input|track)\b/i.test(html)) return html
    return html.replace(IMG_TAG, rewriteImgTag).replace(MEDIA_TAG, stripMediaUrls)
  }

  export function enforceOnElement(element: ImageAttributeTarget): void {
    const style = element.getAttribute("style")
    if (style !== null && REMOTE_STYLE_URL.test(style)) element.removeAttribute("style")
    if (!MEDIA_TAG_NAMES.has(element.tagName.toLowerCase())) return
    for (const name of ATTRIBUTE_NAMES) {
      const value = element.getAttribute(name)
      if (value === null || isInlineSource(value)) continue
      element.removeAttribute(name)
      const host = hostOf(value)
      if (host !== null) element.setAttribute(REMOTE_IMAGE_ATTRIBUTE, host)
    }
  }
}
