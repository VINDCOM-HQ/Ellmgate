import DOMPurify, { type Config } from "dompurify"
import { RemoteImage } from "./remote-image"

export type ModelOutputSanitizer = (html: string) => string

export function createModelOutputSanitizer(config: Config): ModelOutputSanitizer {
  if (typeof window === "undefined") return () => ""
  const purifier = DOMPurify(window)
  if (!purifier.isSupported) return () => ""
  purifier.addHook("afterSanitizeAttributes", (node) => {
    if (node instanceof Element) RemoteImage.enforceOnElement(node)
  })
  return (html) => {
    const sanitized = purifier.sanitize(RemoteImage.neutraliseHtml(html), { ...config, RETURN_TRUSTED_TYPE: false })
    return typeof sanitized === "string" ? sanitized : ""
  }
}

export function modelImageRenderer({
  href,
  title,
  text,
}: {
  href: string
  title?: string | null
  text: string
}): string {
  return RemoteImage.imageHtml(href, text, title)
}
