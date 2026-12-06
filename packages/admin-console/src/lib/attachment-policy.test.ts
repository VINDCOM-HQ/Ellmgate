import { describe, expect, it } from "bun:test"
import {
  ATTACHMENT_LIMITS,
  ATTACHMENT_POLICY_TYPE,
  AttachmentPolicyRule,
  attachmentFormFromRules,
  attachmentFormPayload,
  defaultAttachmentForm,
  formatAttachmentSummary,
  isAttachmentType,
  isSupportedAttachmentMime,
} from "./attachment-policy"

const MIB = 1024 * 1024

describe("isAttachmentType", () => {
  it("recognises only the attachment policy type", () => {
    expect(ATTACHMENT_POLICY_TYPE).toBe("attachment")
    expect(isAttachmentType("attachment")).toBe(true)
    expect(isAttachmentType("attachments")).toBe(false)
    expect(isAttachmentType("content_filter")).toBe(false)
  })
})

describe("isSupportedAttachmentMime", () => {
  it("accepts the types the gateway can take and any text subtype", () => {
    for (const mime of [
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
      "application/pdf",
      "text/plain",
      "text/x-rust",
      "application/json",
    ]) {
      expect(isSupportedAttachmentMime(mime)).toBe(true)
    }
  })

  it("refuses wildcards, parameters and types the gateway never accepts", () => {
    for (const mime of [
      "image/*",
      "*/*",
      "text/plain; charset=utf-8",
      "image/svg+xml",
      "application/zip",
      "text/",
      "TEXT/PLAIN",
      "",
    ]) {
      expect(isSupportedAttachmentMime(mime)).toBe(false)
    }
  })
})

describe("AttachmentPolicyRule", () => {
  it("fills the gateway defaults for omitted fields", () => {
    expect(AttachmentPolicyRule.parse({})).toEqual({
      allowAttachments: true,
      maxFileBytes: 10 * MIB,
      maxTotalBytes: 30 * MIB,
      maxFileCount: 10,
      allowedMimeTypes: [],
    })
  })

  it("lowercases, trims and de-duplicates MIME types", () => {
    const parsed = AttachmentPolicyRule.parse({ allowedMimeTypes: [" Image/PNG ", "image/png", "application/pdf"] })
    expect(parsed.allowedMimeTypes).toEqual(["image/png", "application/pdf"])
  })

  it.each([
    [{ maxFileBytes: 1023 }],
    [{ maxFileBytes: ATTACHMENT_LIMITS.maxFileBytes + 1 }],
    [{ maxTotalBytes: ATTACHMENT_LIMITS.maxTotalBytes + 1 }],
    [{ maxFileCount: 0 }],
    [{ maxFileCount: 11 }],
    [{ maxFileCount: 2.5 }],
    [{ maxFileBytes: 2 * MIB, maxTotalBytes: MIB }],
    [{ allowedMimeTypes: ["image/*"] }],
    [{ allowedMimeTypes: Array.from({ length: 33 }, (_, i) => `text/x-${i}`) }],
    [{ allowAttachments: "yes" }],
    [{ enabled: false }],
  ])("refuses %j", (rule) => {
    expect(AttachmentPolicyRule.safeParse(rule).success).toBe(false)
  })
})

describe("attachment form", () => {
  it("starts from the gateway defaults", () => {
    expect(defaultAttachmentForm()).toEqual({
      allowAttachments: true,
      maxFileMb: "10",
      maxTotalMb: "30",
      maxFileCount: "10",
      allowedMimeTypes: [],
      otherMimeTypes: "",
    })
  })

  it("reads a stored rule, putting types without a checkbox in the other field", () => {
    const form = attachmentFormFromRules([
      {
        allowAttachments: false,
        maxFileBytes: 2 * MIB,
        maxTotalBytes: 5 * MIB,
        maxFileCount: 3,
        allowedMimeTypes: ["image/png", "text/x-rust"],
      },
    ])
    expect(form).toEqual({
      allowAttachments: false,
      maxFileMb: "2",
      maxTotalMb: "5",
      maxFileCount: "3",
      allowedMimeTypes: ["image/png"],
      otherMimeTypes: "text/x-rust",
    })
  })

  it("falls back to the defaults for a missing or unreadable rule", () => {
    expect(attachmentFormFromRules([])).toEqual(defaultAttachmentForm())
    expect(attachmentFormFromRules([{ maxFileBytes: "big" }])).toEqual(defaultAttachmentForm())
    expect(attachmentFormFromRules(null)).toEqual(defaultAttachmentForm())
  })

  it("turns the form into one stored rule in bytes", () => {
    const payload = attachmentFormPayload({
      allowAttachments: true,
      maxFileMb: "2.5",
      maxTotalMb: "5",
      maxFileCount: "4",
      allowedMimeTypes: ["application/pdf"],
      otherMimeTypes: "text/x-rust, Text/X-Go",
    })
    expect(payload).toEqual({
      ok: true,
      rules: [
        {
          allowAttachments: true,
          maxFileBytes: Math.round(2.5 * MIB),
          maxTotalBytes: 5 * MIB,
          maxFileCount: 4,
          allowedMimeTypes: ["application/pdf", "text/x-rust", "text/x-go"],
        },
      ],
    })
  })

  it.each([
    [{ maxFileMb: "0" }, "Per-file size limit must be between 0.1 and 10 MB"],
    [{ maxFileMb: "11" }, "Per-file size limit must be between 0.1 and 10 MB"],
    [{ maxTotalMb: "31" }, "Total size limit must be between 0.1 and 30 MB"],
    [{ maxTotalMb: "abc" }, "Total size limit must be between 0.1 and 30 MB"],
    [{ maxFileCount: "0" }, "File count must be a whole number from 1 to 10"],
    [{ maxFileCount: "1.5" }, "File count must be a whole number from 1 to 10"],
    [{ maxFileMb: "5", maxTotalMb: "4" }, "Total size limit must be at least the per-file size limit"],
    [{ otherMimeTypes: "image/*" }, "image/* is not a file type the gateway accepts"],
  ])("refuses %j", (change, problem) => {
    expect(attachmentFormPayload({ ...defaultAttachmentForm(), ...change })).toEqual({ ok: false, problem })
  })
})

describe("formatAttachmentSummary", () => {
  it("summarises the stored rule", () => {
    expect(formatAttachmentSummary([{ ...AttachmentPolicyRule.parse({}) }])).toBe(
      "Up to 10 files, 10 MB each, 30 MB total, any supported type",
    )
    expect(
      formatAttachmentSummary([
        AttachmentPolicyRule.parse({ maxFileCount: 1, maxFileBytes: MIB / 2, allowedMimeTypes: ["image/png"] }),
      ]),
    ).toBe("Up to 1 file, 0.5 MB each, 30 MB total, 1 allowed type")
    expect(formatAttachmentSummary([AttachmentPolicyRule.parse({ allowAttachments: false })])).toBe(
      "Attachments blocked",
    )
    expect(formatAttachmentSummary([])).toBe("Gateway defaults")
  })
})
