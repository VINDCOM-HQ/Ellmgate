import type { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"

export namespace MachineAdoption {
  export type State = Exclude<EnrollmentToken.AttestationState, "user_enrolled">

  function attested(machine: EnrollmentLifecycle.MachineStatus): State | null {
    if (machine.attestation.state !== "registered") return null
    return machine.attestation.protection === "tpm" ? "attested_tpm" : "attested_software"
  }

  export function stateOf(status: EnrollmentLifecycle.Status): State | null {
    const machine = status.machine
    if (status.state !== "enrolled" || status.source !== "mdm" || machine === undefined) return null
    const registered = attested(machine)
    if (registered) return registered
    if (machine.deviceKey === "absent") return null
    if (machine.attestation.state === "unsupported") return "non_windows"
    if (machine.deviceKey === "unavailable") return null
    return "attestable"
  }
}
