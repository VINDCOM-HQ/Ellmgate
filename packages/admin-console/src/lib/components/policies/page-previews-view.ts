import { DocumentSettings } from "@vindcom/platform-core/schemas/document-settings"

export const DOCUMENT_SETTINGS_PATH = "/api/v1/document-settings"

export const PAGE_PREVIEWS_LABEL = "Show page previews to the model"

export type PagePreviewsState = {
  readonly settings: DocumentSettings.View
  readonly etag: string | null
}

export const PAGE_PREVIEWS_UNLOADED: PagePreviewsState = { settings: DocumentSettings.UNCONFIGURED, etag: null }

export function pagePreviewsState(body: unknown, etag: string | null): PagePreviewsState | null {
  const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined
  const parsed = DocumentSettings.View.safeParse(data)
  return parsed.success ? { settings: parsed.data, etag } : null
}

export function pagePreviewsRequest(state: PagePreviewsState, pagePreviewsToModel: boolean): RequestInit {
  const update: DocumentSettings.Update = { pagePreviewsToModel }
  const headers: Record<string, string> = state.etag
    ? { "Content-Type": "application/json", "If-Match": state.etag }
    : { "Content-Type": "application/json" }
  return { method: "PATCH", headers, body: JSON.stringify(update) }
}

export function pagePreviewsSaveError(status: number): string {
  if (status === 412 || status === 428) {
    return "This setting was changed since the page loaded. The page now shows the current value; make your change again."
  }
  if (status === 403) return "You do not have permission to change this setting."
  if (status === 400) return "The setting could not be saved because the request was not valid."
  return "The setting could not be saved. Try again."
}

export function pagePreviewsSavedMessage(pagePreviewsToModel: boolean): string {
  return pagePreviewsToModel
    ? "Page previews are on. Devices pick up the change at their next sync."
    : "Page previews are off. Devices pick up the change at their next sync."
}

export function pagePreviewsUpdatedText(updatedAt: string | null): string {
  if (updatedAt === null) return "Using the default setting (on)."
  return `Last changed ${new Date(updatedAt).toLocaleString("en-AU")}.`
}
