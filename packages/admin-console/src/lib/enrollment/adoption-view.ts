import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import type { Badge } from "./enrollment-view"

type State = EnrollmentToken.AttestationState

export const STATE_ORDER: readonly State[] = [
  "attested_tpm",
  "attested_software",
  "user_enrolled",
  "attestable",
  "non_windows",
]

const STATES: Readonly<Record<State, { readonly label: string; readonly hint: string; readonly badge: Badge }>> = {
  attested_tpm: {
    label: "Attested, TPM (reported)",
    hint: "Machine-attested keys can satisfy Require enrolled device.",
    badge: { label: "Ready", className: "badge badge-green" },
  },
  attested_software: {
    label: "Attested, software key (reported)",
    hint: "Attested without a TPM; an administrator of the machine could copy the key.",
    badge: { label: "Ready", className: "badge badge-green" },
  },
  user_enrolled: {
    label: "Single-device enrolment",
    hint: "Enrolled with a single-device token; satisfies Require enrolled device.",
    badge: { label: "Ready", className: "badge badge-green" },
  },
  attestable: {
    label: "Windows, not attested",
    hint: 'Run "C:\\Program Files\\Ellmgate\\ellmgate-engine.exe" enrollment attest --machine as SYSTEM to add a machine attestation key.',
    badge: { label: "Action", className: "badge badge-amber" },
  },
  non_windows: {
    label: "macOS and Linux",
    hint: "Asserted by design; these users need a single-device enrolment under Require enrolled device.",
    badge: { label: "Asserted", className: "badge badge-gray" },
  },
}

export type StateRow = {
  readonly state: State
  readonly label: string
  readonly hint: string
  readonly badge: Badge
  readonly count: number
  readonly percent: string
}

export function formatPercent(share: EnrollmentAdoption.Share): string {
  return `${Number(share.percent.toFixed(1))}%`
}

export function stateRows(report: EnrollmentAdoption.Report): StateRow[] {
  return STATE_ORDER.map((state) => ({
    state,
    ...STATES[state],
    count: report.devices.states[EnrollmentAdoption.DEVICE_STATE_KEYS[state]].count,
    percent: formatPercent(report.devices.states[EnrollmentAdoption.DEVICE_STATE_KEYS[state]]),
  }))
}

export function attestedShare(report: EnrollmentAdoption.Report): string {
  const { total, states } = report.devices
  if (total === 0) return "0%"
  const attested = states.attestedTpm.count + states.attestedSoftware.count
  return `${Number(((attested * 100) / total).toFixed(1))}%`
}

const TIER_LABELS: Readonly<Record<EnrollmentAdoption.UserTier, string>> = {
  attestedFresh: "Attested",
  attestedStale: "Attestation stale",
  asserted: "Asserted",
  userEnrollment: "Enrolled device",
  proofLess: "No device proof",
  refused: "Would be refused",
}

export function tierLabel(tier: EnrollmentAdoption.UserTier): string {
  return TIER_LABELS[tier]
}

export function bindingLabel(binding: EnrollmentUserKeyAdmin.Binding): string {
  return binding === "machine_attested" ? "Machine-attested" : "Asserted"
}

const PLATFORM_LABELS: Readonly<Record<EnrollmentAdoption.KeyPlatform, string>> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  unknown: "Not reported",
}

export function keyPlatformLabel(platform: EnrollmentAdoption.KeyPlatform): string {
  return PLATFORM_LABELS[platform]
}

export function stateLabel(state: State): string {
  return STATES[state].label
}

const SESSION_ORDER: readonly EnrollmentUserKeyAdmin.Tier[] = [
  "attestedFresh",
  "userEnrollment",
  "attestedStale",
  "asserted",
  "proofLess",
]

export function deviceSessionsLabel(sessions: EnrollmentUserKeyAdmin.TierCounts): string {
  return SESSION_ORDER.filter((tier) => sessions[tier] > 0)
    .map((tier) => `${TIER_LABELS[tier]}: ${sessions[tier]}`)
    .join(", ")
}
