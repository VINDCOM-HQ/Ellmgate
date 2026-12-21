export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"]
export const ACCEPTED_FILE_TYPES = [...ACCEPTED_IMAGE_TYPES, "application/pdf"]

export const isAcceptedAttachmentType = (mime: string) => ACCEPTED_FILE_TYPES.includes(mime)

type ClipboardEntry = Pick<DataTransferItem, "kind" | "type">

export type PasteIntent<T extends ClipboardEntry> =
  | { kind: "attach"; entries: T[] }
  | { kind: "unsupported" }
  | { kind: "text" }

export function classifyPaste<T extends ClipboardEntry>(
  entries: T[],
  acceptedTypes: readonly string[] = ACCEPTED_FILE_TYPES,
): PasteIntent<T> {
  const files = entries.filter((entry) => entry.kind === "file")
  const accepted = files.filter((entry) => acceptedTypes.includes(entry.type))
  if (accepted.length > 0) return { kind: "attach", entries: accepted }
  if (files.length > 0) return { kind: "unsupported" }
  return { kind: "text" }
}

export function carriesFiles(types: readonly string[] | undefined): boolean {
  return !!types && types.includes("Files")
}
