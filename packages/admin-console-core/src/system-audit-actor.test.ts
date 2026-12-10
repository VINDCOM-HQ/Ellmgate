import { describe, expect, it } from "bun:test"
import { SYSTEM_AUDIT_ACTOR_ID, SystemAuditSubject, systemAuditActor, systemAuditDetails } from "./system-audit-actor"

describe("systemAuditActor", () => {
  it("records the all-zero system id as actor and the service as the raw subject", () => {
    expect(systemAuditActor(SystemAuditSubject.GATEWAY)).toEqual({
      actorId: "00000000-0000-0000-0000-000000000000",
      subject: "gateway-service",
    })
    expect(SYSTEM_AUDIT_ACTOR_ID).toBe("00000000-0000-0000-0000-000000000000")
  })

  it("adds the subject to existing details without dropping them", () => {
    expect(systemAuditDetails(SystemAuditSubject.OBSERVABILITY_RETENTION, { deleted: 3 })).toEqual({
      deleted: 3,
      subject: "observability-retention",
    })
  })

  it("keeps the service subject when the details carry a subject of their own", () => {
    expect(systemAuditDetails(SystemAuditSubject.DISASTER_RECOVERY, { subject: "forged" })).toEqual({
      subject: "disaster-recovery",
    })
  })

  it("names one subject per service writer", () => {
    expect(Object.values(SystemAuditSubject).sort()).toEqual([
      "auth-failure-sampling",
      "canary-notifications",
      "canary-rotation",
      "disaster-recovery",
      "eval-retention",
      "gateway-service",
      "observability-retention",
      "shadow-ai-alerts",
      "shadow-ai-device-agents",
    ])
  })
})
