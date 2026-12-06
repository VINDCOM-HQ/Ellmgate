const TRAILING_SESSION_TIMESTAMP = /\s*[–—-]\s*\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*$/i

export function formatSessionTitleForDisplay(title: string): string {
  const t = title.trim()
  const next = t.replace(TRAILING_SESSION_TIMESTAMP, "").trim()
  return next.length > 0 ? next : t
}
