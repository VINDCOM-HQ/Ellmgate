export const ATTACHMENTS_OMITTED_HEADER = "x-ellmgate-attachments-omitted"

export function attachmentsOmittedFrom(headers: Headers): number | null {
  const raw = headers.get(ATTACHMENTS_OMITTED_HEADER)
  if (!raw || !/^\d{1,6}$/.test(raw.trim())) return null
  const count = Number.parseInt(raw.trim(), 10)
  return count > 0 ? count : null
}

export function attachmentsOmittedText(count: number): string {
  return count === 1
    ? "1 file attached earlier in this chat was left out of this request because it is over the attachment limits or can no longer be sent. Attach it again if it is still needed."
    : `${count} files attached earlier in this chat were left out of this request because they are over the attachment limits or can no longer be sent. Attach them again if they are still needed.`
}
