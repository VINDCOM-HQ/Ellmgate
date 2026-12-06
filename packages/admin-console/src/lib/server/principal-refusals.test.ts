import { describe, expect, it } from "bun:test"
import {
  INTEGRATION_PRINCIPAL_MANAGED,
  SELF_ACTION_REFUSED,
  integrationPrincipalManaged,
  selfActionRefused,
  serviceCredentialRejected,
  usageRecordRefused,
} from "./principal-refusals"

describe("principal refusals", () => {
  it("name a code and carry a sentence as the message", () => {
    for (const refusal of [
      serviceCredentialRejected(),
      integrationPrincipalManaged(),
      selfActionRefused("You cannot suspend your own account."),
      usageRecordRefused(),
    ]) {
      expect(refusal.code).toMatch(/^[a-z][a-z0-9_]*$/)
      expect(refusal.message).not.toBe(refusal.code)
      expect(refusal.message.endsWith(".")).toBe(true)
    }
  })

  it("answer 401, 403 and 422 for their cases", () => {
    expect(serviceCredentialRejected().status).toBe(401)
    expect(integrationPrincipalManaged()).toMatchObject({ status: 403, code: INTEGRATION_PRINCIPAL_MANAGED })
    expect(selfActionRefused("x.")).toMatchObject({ status: 422, code: SELF_ACTION_REFUSED })
    expect(usageRecordRefused()).toMatchObject({ status: 403, code: "forbidden" })
  })
})
