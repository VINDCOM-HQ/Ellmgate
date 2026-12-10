import { GatewayRequestError, type GatewaySessionDownload } from "@/api/gateway-client"
import { messageFromError } from "@/utils/gateway-error-message"

export const CHAT_DOWNLOAD_DISABLED_CODE = "chat_download_disabled"
export const CHAT_DOWNLOAD_TOO_LARGE_CODE = "chat_download_too_large"

const DOWNLOAD_NOT_FOUND_MESSAGE = "This chat could not be found, so it was not downloaded."
const DOWNLOAD_TOO_LARGE_MESSAGE =
  "This chat is too large to download as one file. Ask your administrator if you need a copy of it."
const DOWNLOAD_UNAVAILABLE_MESSAGE =
  "The chat could not be downloaded because your organisation's policy could not be checked. Try again shortly."

export function exportFilename(title: string, ext: string): string {
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "conversation"
  const stamp = new Date().toISOString().slice(0, 10)
  return `${slug}-${stamp}.${ext}`
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

export function sessionDownloadFile(download: GatewaySessionDownload): {
  readonly filename: string
  readonly content: string
  readonly mime: string
} {
  return {
    filename: exportFilename(download.title, "md"),
    content: download.content,
    mime: `${download.mediaType};charset=utf-8`,
  }
}

export function isChatDownloadRefusal(error: unknown): boolean {
  return error instanceof GatewayRequestError && error.code === CHAT_DOWNLOAD_DISABLED_CODE
}

export function chatDownloadErrorMessage(error: unknown): string {
  if (error instanceof GatewayRequestError) {
    if (error.code === CHAT_DOWNLOAD_DISABLED_CODE) return error.message
    if (error.code === CHAT_DOWNLOAD_TOO_LARGE_CODE) return DOWNLOAD_TOO_LARGE_MESSAGE
    if (error.status === 404) return DOWNLOAD_NOT_FOUND_MESSAGE
    if (error.status === 502 || error.status === 503) return DOWNLOAD_UNAVAILABLE_MESSAGE
  }
  return messageFromError(error)
}
