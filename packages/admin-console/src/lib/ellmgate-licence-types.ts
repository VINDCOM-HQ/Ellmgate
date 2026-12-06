export type EllmgateLicenceDocumentId = "sustainable_use" | "enterprise"

export type EllmgateLicenceDocument = {
  id: EllmgateLicenceDocumentId
  title: string
  shortTitle: string
  filename: string
  publicPath: string
  summary: string
  markdown: string
}

export type EllmgateSoftwareLicenceModel = {
  modelName: string
  modelDescription: string
  licensor: string
  copyrightYears: string
  allowedUses: readonly string[]
  restrictedUses: readonly string[]
  editionNotes: {
    community: string
    enterprise: string
  }
}
