import { describe, expect, it } from "bun:test"
import path from "path"
import { MachineAdoption } from "@vindcom/platform-core/enrollment/machine-adoption"
import { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"

const ENROLLMENT_ID = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

function machineStatus(machine: EnrollmentLifecycle.MachineStatus): EnrollmentLifecycle.Status {
  return EnrollmentLifecycle.Status.parse({
    state: "enrolled",
    consoleHost: "console.example.com",
    enrollmentId: ENROLLMENT_ID,
    source: "mdm",
    machine,
  })
}

describe("MachineAdoption.stateOf", () => {
  it("maps the device-side machine status onto each console adoption state for a machine enrolment", () => {
    const cases: ReadonlyArray<readonly [EnrollmentLifecycle.MachineStatus, MachineAdoption.State]> = [
      [
        { deviceKey: "present", attestation: { state: "registered", protection: "tpm" }, userKeys: "present" },
        "attested_tpm",
      ],
      [
        { deviceKey: "present", attestation: { state: "registered", protection: "software" }, userKeys: "present" },
        "attested_software",
      ],
      [{ deviceKey: "present", attestation: { state: "none" }, userKeys: "present" }, "attestable"],
      [
        { deviceKey: "present", attestation: { state: "pending", protection: "tpm" }, userKeys: "present" },
        "attestable",
      ],
      [{ deviceKey: "present", attestation: { state: "unsupported" }, userKeys: "present" }, "non_windows"],
    ]
    for (const [machine, expected] of cases) {
      expect(MachineAdoption.stateOf(machineStatus(machine))).toBe(expected)
    }
    const reached = new Set<EnrollmentToken.AttestationState>(cases.map(([, state]) => state))
    expect(EnrollmentToken.ATTESTATION_STATES.filter((state) => !reached.has(state))).toEqual(["user_enrolled"])
  })

  it("reports no state when the device cannot tell or the status is not an active machine enrolment", () => {
    const unknown: EnrollmentLifecycle.MachineStatus = {
      deviceKey: "unavailable",
      attestation: { state: "none" },
      userKeys: "present",
    }
    expect(MachineAdoption.stateOf(machineStatus(unknown))).toBeNull()
    const lost: EnrollmentLifecycle.MachineStatus = {
      deviceKey: "absent",
      attestation: { state: "none" },
      userKeys: "absent",
    }
    expect(MachineAdoption.stateOf(machineStatus(lost))).toBeNull()
    const attested: EnrollmentLifecycle.MachineStatus = {
      deviceKey: "unavailable",
      attestation: { state: "registered", protection: "tpm" },
      userKeys: "present",
    }
    expect(MachineAdoption.stateOf(machineStatus(attested))).toBe("attested_tpm")
    const machine = machineStatus(attested).machine
    expect(MachineAdoption.stateOf({ state: "unenrolled", machine })).toBeNull()
    expect(
      MachineAdoption.stateOf({ state: "revoked", enrollmentId: ENROLLMENT_ID, source: "mdm", machine }),
    ).toBeNull()
    expect(
      MachineAdoption.stateOf({ state: "enrolled", enrollmentId: ENROLLMENT_ID, source: "user", machine }),
    ).toBeNull()
    expect(MachineAdoption.stateOf({ state: "enrolled", enrollmentId: ENROLLMENT_ID, source: "mdm" })).toBeNull()
  })

  it("gives every valid machine status in the shared fixture at most one adoption state", async () => {
    const fixtures = (await Bun.file(
      path.join(import.meta.dir, "../../test/fixtures/enrollment/enrollment-status.json"),
    ).json()) as { valid: ReadonlyArray<{ readonly name: string; readonly value: unknown }> }
    const withMachine = fixtures.valid
      .map((entry) => EnrollmentLifecycle.Status.parse(entry.value))
      .filter((status) => status.machine !== undefined)
    expect(withMachine.length).toBeGreaterThanOrEqual(8)
    for (const status of withMachine) {
      const state = MachineAdoption.stateOf(status)
      expect(state === null || EnrollmentToken.ATTESTATION_STATES.includes(state)).toBe(true)
    }
  })
})
