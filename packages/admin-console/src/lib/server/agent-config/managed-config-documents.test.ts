import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test"

const warnings: Array<{ message: string; fields: unknown }> = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (message: string, fields: unknown) => warnings.push({ message, fields }),
    info: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  },
}))

const { agentDocuments } = await import("./managed-config-documents")

type Policy = { id: string; type: string; enabled: boolean; rules: Record<string, unknown>[] }

const ATTACHMENTS_ID = "e0000000-0000-4000-8000-000000000001"

function attachmentPolicy(rule: Record<string, unknown>, overrides: Partial<Policy> = {}): Policy {
  return { id: ATTACHMENTS_ID, type: "attachment", enabled: true, rules: [rule], ...overrides }
}

function sectionFor(
  policies: readonly Policy[],
  options: { pagePreviewsToModel?: boolean; documentRenderingLicensed?: boolean } = {},
) {
  return agentDocuments({
    pagePreviewsToModel: options.pagePreviewsToModel ?? true,
    documentRenderingLicensed: options.documentRenderingLicensed ?? true,
    policies,
  })
}

describe("managed config documents section", () => {
  beforeEach(() => {
    warnings.length = 0
  })

  test("is sent when the switch is on, the licence grants rendering and the gateway defaults allow attachments", () => {
    expect(sectionFor([])).toEqual({ pagePreviewsToModel: true })
  })

  test("is sent when the attachment policy allows PNG and at least four files", () => {
    const policy = attachmentPolicy({ allowedMimeTypes: ["image/png", "application/pdf"], maxFileCount: 4 })
    expect(sectionFor([policy])).toEqual({ pagePreviewsToModel: true })
  })

  test("is left out while the administrator has switched previews off", () => {
    expect(sectionFor([], { pagePreviewsToModel: false })).toBeUndefined()
  })

  test("is left out without the documentRendering licence", () => {
    expect(sectionFor([], { documentRenderingLicensed: false })).toBeUndefined()
  })

  test("is left out while attachments are switched off", () => {
    expect(sectionFor([attachmentPolicy({ allowAttachments: false })])).toBeUndefined()
  })

  test("is left out while the attachment policy does not allow PNG", () => {
    expect(sectionFor([attachmentPolicy({ allowedMimeTypes: ["image/jpeg", "application/pdf"] })])).toBeUndefined()
  })

  test("is left out while fewer than four files are allowed in a message", () => {
    expect(sectionFor([attachmentPolicy({ maxFileCount: 3 })])).toBeUndefined()
  })

  test("uses the strictest of several enabled attachment policies", () => {
    const wide = attachmentPolicy({ maxFileCount: 10 })
    const narrow = attachmentPolicy({ maxFileCount: 2 }, { id: "e0000000-0000-4000-8000-000000000002" })
    expect(sectionFor([wide, narrow])).toBeUndefined()
  })

  test("ignores disabled attachment policies and policies of other types", () => {
    const disabled = attachmentPolicy({ allowAttachments: false }, { enabled: false })
    const toolPolicy: Policy = { id: "f0", type: "tool", enabled: true, rules: [{ allowAttachments: false }] }
    expect(sectionFor([disabled, toolPolicy])).toEqual({ pagePreviewsToModel: true })
  })

  test("is left out and warns when an enabled attachment policy cannot be read", () => {
    expect(sectionFor([attachmentPolicy({ maxFileCount: "many" })])).toBeUndefined()
    expect(warnings).toEqual([
      {
        message: "attachment policy rule unreadable: page previews are not sent to the model",
        fields: { policyId: ATTACHMENTS_ID },
      },
    ])
  })
})

afterAll(() => {
  mock.restore()
})
