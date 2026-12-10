import z from "zod"

export namespace DocumentSettings {
  export const DEFAULT_PAGE_PREVIEWS_TO_MODEL = true
  export const PREVIEW_PAGES = 4
  export const PREVIEW_MIME_TYPE = "image/png"

  export const Managed = z.strictObject({ pagePreviewsToModel: z.boolean() })
  export type Managed = z.infer<typeof Managed>

  export const Update = z.strictObject({ pagePreviewsToModel: z.boolean() }).meta({ ref: "DocumentSettingsUpdate" })
  export type Update = z.infer<typeof Update>

  export const View = z
    .strictObject({ pagePreviewsToModel: z.boolean(), updatedAt: z.string().nullable() })
    .meta({ ref: "DocumentSettings" })
  export type View = z.infer<typeof View>

  export const UNCONFIGURED: View = { pagePreviewsToModel: DEFAULT_PAGE_PREVIEWS_TO_MODEL, updatedAt: null }

  export type PreviewConditions = {
    readonly adminSwitch: boolean
    readonly licensed: boolean
    readonly attachmentsEnabled: boolean
    readonly allowedMimeTypes: readonly string[]
    readonly maxFileCount: number
  }

  export function previewsAllowed(conditions: PreviewConditions): boolean {
    const pngAllowed =
      conditions.allowedMimeTypes.length === 0 || conditions.allowedMimeTypes.includes(PREVIEW_MIME_TYPE)
    return (
      conditions.adminSwitch &&
      conditions.licensed &&
      conditions.attachmentsEnabled &&
      pngAllowed &&
      conditions.maxFileCount >= PREVIEW_PAGES
    )
  }

  export function toManaged(conditions: PreviewConditions): Managed | undefined {
    return previewsAllowed(conditions) ? { pagePreviewsToModel: true } : undefined
  }
}
