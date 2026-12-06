import {
  ATTACHMENT_LIMITS,
  TOO_LARGE_MESSAGE,
  UNREADABLE_MESSAGE,
  attachmentFromBytes,
  type AttachmentResult,
  type PromptAttachment,
} from "../panel/attachment-rules"

export const URI_LIST_TYPES = ["application/vnd.code.uri-list", "text/uri-list"] as const

export function uriListOf(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

export type Partitioned = { readonly attachments: PromptAttachment[]; readonly refusal?: string }

export function partition(results: readonly AttachmentResult[]): Partitioned {
  const attachments = results.flatMap((result) => (result.ok ? [result.attachment] : []))
  const refused = results.find((result) => !result.ok)
  return refused && !refused.ok ? { attachments, refusal: refused.message } : { attachments }
}

export async function readDroppedFile(file: File): Promise<AttachmentResult> {
  if (file.size > ATTACHMENT_LIMITS.fileBytes) return { ok: false, message: TOO_LARGE_MESSAGE }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    return attachmentFromBytes(file.name, bytes, file.type)
  } catch {
    return { ok: false, message: UNREADABLE_MESSAGE }
  }
}

export function droppedUris(transfer: Pick<DataTransfer, "getData">): string[] {
  for (const type of URI_LIST_TYPES) {
    const uris = uriListOf(transfer.getData(type))
    if (uris.length > 0) return uris
  }
  return []
}
