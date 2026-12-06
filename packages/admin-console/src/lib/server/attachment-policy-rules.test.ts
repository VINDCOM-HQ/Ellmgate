import { describe, expect, it } from "bun:test"
import { GatewayPolicyApi } from "@vindcom/platform-core/internal-api/gateway-policy"
import {
  ATTACHMENT_GATEWAY_DEFAULTS,
  assertAttachmentPolicyUntargeted,
  effectiveAttachmentPolicy,
  savableAttachmentRules,
} from "./attachment-policy-rules"

const MIB = 1024 * 1024

function rule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    allowAttachments: true,
    maxFileBytes: 10 * MIB,
    maxTotalBytes: 30 * MIB,
    maxFileCount: 10,
    allowedMimeTypes: [],
    ...overrides,
  }
}

describe("savableAttachmentRules", () => {
  it("stores exactly one parsed rule with defaults filled", () => {
    expect(savableAttachmentRules([{ maxFileCount: 2 }])).toEqual([rule({ maxFileCount: 2 })])
  })

  it.each([[[]], [[rule(), rule()]], [[{ maxFileBytes: 0 }]], [[{ permission: "bash", action: "deny" }]]])(
    "refuses %j with a 400",
    (rules) => {
      expect(() => savableAttachmentRules(rules)).toThrow()
    },
  )
})

describe("assertAttachmentPolicyUntargeted", () => {
  it("allows an attachment policy with no role or user targets", () => {
    expect(() => assertAttachmentPolicyUntargeted("attachment", [], [])).not.toThrow()
  })

  it("refuses role or user targets on an attachment policy", () => {
    expect(() => assertAttachmentPolicyUntargeted("attachment", ["r"], [])).toThrow()
    expect(() => assertAttachmentPolicyUntargeted("attachment", [], ["u"])).toThrow()
  })

  it("leaves other policy types alone", () => {
    expect(() => assertAttachmentPolicyUntargeted("tool", ["r"], ["u"])).not.toThrow()
  })
})

describe("effectiveAttachmentPolicy", () => {
  const warnings: unknown[] = []
  const warn = (policy: unknown) => warnings.push(policy)

  it("returns the gateway defaults when no attachment policy is enabled", () => {
    expect(effectiveAttachmentPolicy([], warn)).toEqual(ATTACHMENT_GATEWAY_DEFAULTS)
    expect(ATTACHMENT_GATEWAY_DEFAULTS).toEqual({
      enabled: true,
      maxFileBytes: 10 * MIB,
      maxTotalBytes: 30 * MIB,
      maxFileCount: 10,
      allowedMimeTypes: [],
    })
  })

  it("returns what one stored policy says in the gateway wire shape", () => {
    const policy = effectiveAttachmentPolicy(
      [
        {
          id: "p1",
          rules: [
            rule({
              allowAttachments: false,
              maxFileBytes: MIB,
              maxTotalBytes: 2 * MIB,
              maxFileCount: 3,
              allowedMimeTypes: ["image/png"],
            }),
          ],
        },
      ],
      warn,
    )
    expect(policy).toEqual({
      enabled: false,
      maxFileBytes: MIB,
      maxTotalBytes: 2 * MIB,
      maxFileCount: 3,
      allowedMimeTypes: ["image/png"],
    })
    expect(GatewayPolicyApi.AttachmentPolicyResponse.parse({ data: policy })).toEqual({ data: policy })
  })

  it("applies the strictest value of each field across several policies", () => {
    expect(
      effectiveAttachmentPolicy(
        [
          {
            id: "a",
            rules: [
              rule({ maxFileBytes: 2 * MIB, maxFileCount: 8, allowedMimeTypes: ["image/png", "application/pdf"] }),
            ],
          },
          {
            id: "b",
            rules: [
              rule({
                maxFileBytes: 4 * MIB,
                maxTotalBytes: 4 * MIB,
                maxFileCount: 5,
                allowedMimeTypes: ["application/pdf", "text/plain"],
              }),
            ],
          },
          { id: "c", rules: [rule()] },
        ],
        warn,
      ),
    ).toEqual({
      enabled: true,
      maxFileBytes: 2 * MIB,
      maxTotalBytes: 4 * MIB,
      maxFileCount: 5,
      allowedMimeTypes: ["application/pdf"],
    })
  })

  it("turns attachments off when the allowlists have no type in common", () => {
    const policy = effectiveAttachmentPolicy(
      [
        { id: "a", rules: [rule({ allowedMimeTypes: ["image/png"] })] },
        { id: "b", rules: [rule({ allowedMimeTypes: ["application/pdf"] })] },
      ],
      warn,
    )
    expect(policy.enabled).toBe(false)
  })

  it("fails closed and warns when a stored rule cannot be read", () => {
    warnings.length = 0
    const policy = effectiveAttachmentPolicy([{ id: "broken", rules: [{ maxFileBytes: "lots" }] }], warn)
    expect(policy.enabled).toBe(false)
    expect(warnings).toEqual(["broken"])
    expect(effectiveAttachmentPolicy([{ id: "empty", rules: [] }], warn).enabled).toBe(false)
  })
})
