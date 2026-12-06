const INLINE_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp"])

export function isInlineImage(mime: string): boolean {
  const essence = mime.split(";")[0] ?? ""
  return INLINE_IMAGE_MIME.has(essence.trim().toLowerCase())
}
