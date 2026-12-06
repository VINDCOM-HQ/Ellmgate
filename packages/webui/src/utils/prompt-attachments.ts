import type { ThreadBlockInput } from "@/types/chat-thread"

export const WEBUI_MAX_ATTACHMENTS = 8
export const WEBUI_MAX_FILE_BYTES = 12 * 1024 * 1024

export type PromptPartInput = ThreadBlockInput

export function mimeAllowed(mime: string): boolean {
  if (mime === "text/plain") return true
  if (mime === "image/svg+xml") return false
  if (mime.startsWith("image/")) return true
  if (mime === "application/pdf") return true
  return false
}

export function inferMime(file: File): string {
  if (file.type && file.type.length > 0) {
    return file.type.split(";")[0]!.trim().toLowerCase()
  }
  const ext = file.name.split(".").pop()?.toLowerCase()
  const map: Record<string, string> = {
    txt: "text/plain",
    png: "image/png",
    jpeg: "image/jpeg",
    jpg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    pdf: "application/pdf",
  }
  return map[ext ?? ""] ?? "application/octet-stream"
}

export function validateStagedFiles(files: File[]): { ok: true } | { ok: false; error: string } {
  if (files.length > WEBUI_MAX_ATTACHMENTS) {
    return { ok: false, error: `At most ${WEBUI_MAX_ATTACHMENTS} files per message.` }
  }
  for (const f of files) {
    if (f.size > WEBUI_MAX_FILE_BYTES) {
      return {
        ok: false,
        error: `File is too large (“${f.name}”). Maximum size is ${WEBUI_MAX_FILE_BYTES / (1024 * 1024)} MB.`,
      }
    }
    const mime = inferMime(f)
    if (!mimeAllowed(mime)) {
      return {
        ok: false,
        error: `File type not supported (“${f.name}”). Use plain text, images, or PDF.`,
      }
    }
  }
  return { ok: true }
}

async function readFileAsText(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  return new TextDecoder("utf-8", { fatal: false }).decode(buf)
}

async function readFileAsDataURL(file: File): Promise<string> {
  const mime = inferMime(file)
  const buf = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const chunk = 8192
  for (let i = 0; i < buf.length; i += chunk) {
    const slice = buf.subarray(i, Math.min(i + chunk, buf.length))
    binary += String.fromCharCode(...slice)
  }
  const base64 = btoa(binary)
  return `data:${mime};base64,${base64}`
}

export async function filesToPromptParts(
  files: File[],
): Promise<{ ok: true; parts: PromptPartInput[] } | { ok: false; error: string }> {
  const v = validateStagedFiles(files)
  if (!v.ok) return v
  const parts: PromptPartInput[] = []
  for (const file of files) {
    const mime = inferMime(file)
    if (mime === "text/plain") {
      const text = await readFileAsText(file)
      parts.push({
        type: "text",
        text: `[${file.name}]\n${text}`,
      })
    } else {
      const dataUrl = await readFileAsDataURL(file)
      parts.push({
        type: "file",
        mime,
        filename: file.name,
        url: dataUrl,
      })
    }
  }
  return { ok: true, parts }
}
