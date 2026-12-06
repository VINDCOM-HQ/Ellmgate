import DOMPurify from "dompurify"
import { RemoteImage } from "../components/files/remote-image"

const POLICY = {
  USE_PROFILES: { html: true, mathMl: true },
  SANITIZE_NAMED_PROPS: true,
  SANITIZE_DOM: true,
  FORBID_TAGS: ["style", "iframe", "object", "embed", "form", "link", "base"],
  FORBID_CONTENTS: ["style", "script"],
  FORBID_ATTR: ["formaction", "srcdoc"],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|blob):|#|\/(?!\/))/i,
  ALLOW_UNKNOWN_PROTOCOLS: false,
}

function hardenNewTabLinks(node: Element) {
  if (!(node instanceof HTMLAnchorElement) || node.target !== "_blank") return
  const rel = new Set((node.getAttribute("rel") ?? "").split(/\s+/).filter(Boolean))
  rel.add("noopener")
  rel.add("noreferrer")
  node.setAttribute("rel", [...rel].join(" "))
}

let hooksInstalled = false

function installHooks() {
  if (hooksInstalled || typeof window === "undefined" || !DOMPurify.isSupported) return
  DOMPurify.addHook("afterSanitizeAttributes", hardenNewTabLinks)
  DOMPurify.addHook("afterSanitizeAttributes", (node: Element) => RemoteImage.enforceOnElement(node))
  hooksInstalled = true
}

export function sanitizeMarkdownHtml(html: string): string {
  if (!DOMPurify.isSupported) return ""
  installHooks()
  return DOMPurify.sanitize(RemoteImage.neutraliseHtml(html), POLICY)
}
