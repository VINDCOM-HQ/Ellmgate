import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"

export function withinProofWindow(ts: number, now: Date): boolean {
  return Math.abs(Math.floor(now.getTime() / 1000) - ts) <= EnrollmentProtocol.DEVICE_PROOF_WINDOW_SECONDS
}
