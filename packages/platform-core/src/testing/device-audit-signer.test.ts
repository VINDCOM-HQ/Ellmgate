import { describe, expect, it } from "bun:test"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { createDeviceAuditSigner } from "./device-audit-signer"

const DEVICE = "734c7152057092bf42de8c87720012cd1cc3cdb5faed712403bdc02343caad0d"

describe("createDeviceAuditSigner", () => {
  it("signs lines the device record check accepts, chained by hash", () => {
    const signer = createDeviceAuditSigner(DEVICE, "desktop")
    const [first, second] = signer.chain(3, DeviceAuditRecord.GENESIS, [{ category: "a" }, { category: "b" }])
    const checkedFirst = DeviceAuditRecord.check(first?.line ?? "")
    const checkedSecond = DeviceAuditRecord.check(second?.line ?? "")
    expect(checkedFirst.ok && checkedFirst.hash).toBe(first?.hash ?? "")
    expect(checkedSecond.ok && checkedSecond.fields.prev).toBe(first?.hash ?? "")
    expect(checkedSecond.ok && checkedSecond.fields.key).toBe(signer.key)
    expect(checkedSecond.ok && checkedSecond.fields.agentType).toBe("desktop")
    expect(second?.sequence).toBe(4)
  })
})
