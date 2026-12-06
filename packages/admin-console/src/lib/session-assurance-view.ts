import { z } from "zod"

const PendingDowngrade = z.object({
  observations: z.number().int().nonnegative().max(1000),
  since: z.string().max(40),
})

const Response = z.object({
  data: z.object({
    assurance: z.enum(["idp_auth_time", "engine_tracked", "unknown"]),
    provider: z.string().max(64).optional(),
    pinned: z.boolean().optional(),
    observed: z.boolean().optional(),
    pendingDowngrade: PendingDowngrade.nullable().optional(),
    guidance: z
      .object({
        text: z.string().max(600),
        link: z.string().url().startsWith("https://"),
      })
      .optional(),
  }),
})

export type SessionAssuranceView = {
  readonly strong: boolean
  readonly title: string
  readonly summary: string
  readonly guidance: { readonly text: string; readonly link: string } | null
  readonly pinned: boolean
  readonly observed: boolean
  readonly unobservedWarning: string | null
  readonly pendingDowngrade: z.infer<typeof PendingDowngrade> | null
  readonly pendingText: string | null
}

const UNKNOWN: SessionAssuranceView = {
  strong: false,
  title: "not yet determined",
  summary:
    "Sign in with the identity provider to see whether it sends the sign-in time. Timeouts are enforced either way.",
  guidance: null,
  pinned: false,
  observed: false,
  unobservedWarning: null,
  pendingDowngrade: null,
  pendingText: null,
}

const UNOBSERVED_WARNING =
  "No agent has signed in through this identity provider yet, so Ellmgate does not know whether it sends auth_time. If it does not, strict mode refuses every agent token until it is turned off. Sign one agent in first, or acknowledge this to turn strict mode on now."

function pendingText(pending: z.infer<typeof PendingDowngrade> | null): string | null {
  if (!pending) return null
  return `${pending.observations} recent interactive sign-in${pending.observations === 1 ? "" : "s"} arrived without auth_time. Until the level changes, the gateway refuses agent tokens without auth_time, so affected users cannot run models. If your identity provider stopped sending auth_time, the owner can confirm the switch (after re-entering their password or signing in again); the console never switches on its own, and strict mode must be off first.`
}

export function describeSessionAssurance(input: unknown): SessionAssuranceView {
  const parsed = Response.safeParse(input)
  if (!parsed.success) return UNKNOWN
  const { assurance, guidance } = parsed.data.data
  const pinned = parsed.data.data.pinned ?? false
  const pendingDowngrade = parsed.data.data.pendingDowngrade ?? null
  const observed = parsed.data.data.observed ?? true
  const controls = {
    pinned,
    observed,
    unobservedWarning: observed || pinned ? null : UNOBSERVED_WARNING,
    pendingDowngrade,
    pendingText: pendingText(pendingDowngrade),
  }
  if (assurance === "idp_auth_time") {
    return {
      strong: true,
      title: "measured from the sign-in time from your identity provider",
      summary:
        "Your identity provider sends auth_time, so the absolute timeout runs from the user's actual sign-in and token refreshes cannot extend it.",
      guidance: null,
      ...controls,
    }
  }
  if (assurance === "engine_tracked") {
    return {
      strong: false,
      title: "tracked by the Ellmgate engine",
      summary:
        "Your identity provider does not send auth_time. Timeouts are still enforced: each device measures them from the user's last interactive sign-in and asks for a fresh sign-in on expiry.",
      guidance: guidance ?? null,
      ...controls,
    }
  }
  return { ...UNKNOWN, ...controls }
}

export function sessionAssuranceFailureText(code: string | null, fallback: string): string {
  switch (code) {
    case "session_assurance_pinned":
      return "Strict mode is on. Turn it off before switching to engine-tracked sessions."
    case "no_pending_downgrade":
      return "There is no pending change to confirm."
    case "idp_auth_time_missing":
      return "Strict mode needs an identity provider that sends auth_time. Without it every agent token would be refused."
    case "idp_auth_time_unobserved":
      return "No agent has signed in through this identity provider yet. Tick the acknowledgement to turn strict mode on anyway."
    case "identity_provider_required":
      return "Strict mode needs an enabled identity provider whose agent tokens the gateway checks."
    default:
      return fallback
  }
}
