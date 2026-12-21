import { z } from "zod"

export const ATTACHMENT_LIMITS = {
  count: 10,
  fileBytes: 10 * 1024 * 1024,
  totalBytes: 30 * 1024 * 1024,
  textBytes: 2 * 1024 * 1024,
} as const

export const MAX_ATTACHMENT_NAME = 200

export const TOO_LARGE_MESSAGE =
  "The attachments are larger, or more numerous, than the gateway accepts. Remove some and try again."
export const TYPE_MESSAGE = "This file type cannot be sent to the model. Attach an image, a PDF or a text file."
export const MODEL_ATTACHMENT_MESSAGE = "Some attachments are unsupported by this model. Remove them or choose another agent."
export const UNREADABLE_MESSAGE = "An attachment could not be read, so it was not added. Attach the file again."

const BINARY_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]

const TEXT_APPLICATION_TYPES: readonly string[] = [
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-sh",
]

const EXTENSION_TYPES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    pdf: "application/pdf",
    md: "text/markdown",
    markdown: "text/markdown",
    csv: "text/csv",
    html: "text/html",
    htm: "text/html",
    css: "text/css",
    json: "application/json",
    xml: "application/xml",
    yaml: "application/yaml",
    yml: "application/yaml",
    toml: "application/toml",
    sh: "application/x-sh",
  }),
)

const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  "zip",
  "gz",
  "tgz",
  "7z",
  "rar",
  "exe",
  "dll",
  "so",
  "dylib",
  "bin",
  "class",
  "jar",
  "wasm",
  "mp3",
  "mp4",
  "mov",
  "avi",
  "bmp",
  "tiff",
  "ico",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
])

const DATA_URL = /^data:([a-z]+\/[a-z0-9.+-]{1,80});base64,([A-Za-z0-9+/]*={0,2})$/

export const PromptAttachment = z
  .object({
    fileName: z.string().min(1).max(MAX_ATTACHMENT_NAME),
    mediaType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]{1,80}$/),
    dataUrl: z.string().regex(DATA_URL),
    size: z.number().int().min(0).max(ATTACHMENT_LIMITS.fileBytes),
  })
  .refine((attachment) => attachment.dataUrl.startsWith(`data:${attachment.mediaType};base64,`), {
    message: "the data URL must carry the declared media type",
    path: ["dataUrl"],
  })
export type PromptAttachment = z.infer<typeof PromptAttachment>

export type AttachmentResult =
  { readonly ok: true; readonly attachment: PromptAttachment } | { readonly ok: false; readonly message: string }

export function isTextType(mediaType: string): boolean {
  return mediaType.startsWith("text/") || TEXT_APPLICATION_TYPES.includes(mediaType)
}

export function isCarriedType(mediaType: string): boolean {
  return BINARY_TYPES.includes(mediaType) || isTextType(mediaType)
}

function extensionOf(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? ""
  const dot = base.lastIndexOf(".")
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ""
}

function normalisedType(raw: string | undefined): string | undefined {
  const type = raw?.split(";")[0]?.trim().toLowerCase()
  return type && type.length > 0 ? type : undefined
}

export function mediaTypeFor(fileName: string, declared?: string): string | undefined {
  const type = normalisedType(declared)
  if (type && isCarriedType(type)) return type
  const extension = extensionOf(fileName)
  const known = EXTENSION_TYPES.get(extension)
  if (known) return known
  if (type && type !== "application/octet-stream") return undefined
  return BINARY_EXTENSIONS.has(extension) ? undefined : "text/plain"
}

export function attachmentName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? ""
  const cleaned = Array.from(base)
    .filter((char) => char >= " " && char !== "`" && char !== "\u007f")
    .join("")
    .slice(0, MAX_ATTACHMENT_NAME)
    .trim()
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "attachment"
}

export function base64Of(bytes: Uint8Array): string {
  const chunk = 0x8000
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + chunk)))
  }
  return btoa(parts.join(""))
}

function readsAsText(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

export function attachmentFromBytes(rawName: string, bytes: Uint8Array, declared?: string): AttachmentResult {
  const fileName = attachmentName(rawName)
  const mediaType = mediaTypeFor(fileName, declared)
  if (!mediaType) return { ok: false, message: TYPE_MESSAGE }
  if (bytes.length > ATTACHMENT_LIMITS.fileBytes) return { ok: false, message: TOO_LARGE_MESSAGE }
  if (isTextType(mediaType) && !readsAsText(bytes)) return { ok: false, message: TYPE_MESSAGE }
  return {
    ok: true,
    attachment: {
      fileName,
      mediaType,
      dataUrl: `data:${mediaType};base64,${base64Of(bytes)}`,
      size: bytes.length,
    },
  }
}

export function textAttachment(rawName: string, text: string): AttachmentResult {
  const fileName = attachmentName(rawName)
  const declared = mediaTypeFor(fileName)
  const mediaType = declared && isTextType(declared) ? declared : "text/plain"
  return attachmentFromBytes(fileName, new TextEncoder().encode(text), mediaType)
}

export function selectionName(fileName: string, startLine: number, endLine: number): string {
  const base = attachmentName(fileName)
  const dot = base.lastIndexOf(".")
  const stem = dot > 0 ? base.slice(0, dot) : base
  const extension = dot > 0 ? base.slice(dot) : ".txt"
  const lines = startLine === endLine ? `line-${startLine}` : `lines-${startLine}-${endLine}`
  return `${stem}-${lines}${extension}`
}

export function attachmentsRefusal(
  attachments: readonly Pick<PromptAttachment, "mediaType" | "size">[],
): string | undefined {
  if (attachments.some((attachment) => !isCarriedType(attachment.mediaType))) return TYPE_MESSAGE
  const total = attachments.reduce((sum, attachment) => sum + attachment.size, 0)
  const text = attachments
    .filter((attachment) => isTextType(attachment.mediaType))
    .reduce((sum, attachment) => sum + attachment.size, 0)
  const overLimit =
    attachments.length > ATTACHMENT_LIMITS.count ||
    attachments.some((attachment) => attachment.size > ATTACHMENT_LIMITS.fileBytes) ||
    total > ATTACHMENT_LIMITS.totalBytes ||
    text > ATTACHMENT_LIMITS.textBytes
  return overLimit ? TOO_LARGE_MESSAGE : undefined
}

export function attachmentBlock(attachment: PromptAttachment) {
  return {
    type: "attachment" as const,
    mediaType: attachment.mediaType,
    fileName: attachment.fileName,
    url: attachment.dataUrl,
  }
}

export class AttachmentRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "AttachmentRefusedError"
  }
}

export function omittedNotice(count: number): string | undefined {
  if (count <= 0) return undefined
  return count === 1
    ? "1 file attached earlier in this session was left out of the request because it is over the attachment limits or can no longer be sent."
    : `${count} files attached earlier in this session were left out of the request because they are over the attachment limits or can no longer be sent.`
}
