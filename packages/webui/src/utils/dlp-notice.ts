export const DLP_REDACTIONS_HEADER = "x-ellmgate-dlp-redactions"

export function redactionNoticeFrom(headers: Headers): number | null {
  const raw = headers.get(DLP_REDACTIONS_HEADER)
  if (!raw || !/^\d{1,6}$/.test(raw.trim())) return null
  const count = Number.parseInt(raw.trim(), 10)
  return count > 0 ? count : null
}

export function redactionNoticeText(count: number): string {
  return count === 1
    ? "1 sensitive value was redacted before this reached the model."
    : `${count} sensitive values were redacted before this reached the model.`
}
