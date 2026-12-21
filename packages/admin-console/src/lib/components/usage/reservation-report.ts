import { z } from "zod"
import { consoleFetch } from "#lib/console-fetch.ts"
import type { ReservationHealth } from "./usage-types"

const Summary = z.strictObject({
  heldCount: z.number().int().nonnegative(),
  settledCount: z.number().int().nonnegative(),
  heldTokens: z.number().nonnegative(),
  heldCostMicroCents: z.number().nonnegative(),
  unpricedHeldCount: z.number().int().nonnegative(),
  oldestHeldAt: z.string().nullable(),
})

const ReservationReport = z.strictObject({
  data: z.strictObject({ ordinary: Summary, integration: Summary }),
})

export function reservationHealthOf(body: unknown): ReservationHealth[] | null {
  const parsed = ReservationReport.safeParse(body)
  if (!parsed.success) return null
  const { ordinary, integration } = parsed.data.data
  return [
    { kind: "ordinary", ...ordinary },
    { kind: "integration", ...integration },
  ]
}

export async function fetchReservationHealth(signal: AbortSignal): Promise<ReservationHealth[] | null> {
  try {
    const response = await consoleFetch("/api/v1/usage/reservations?days=30", { signal })
    return response.ok ? reservationHealthOf(await response.json()) : null
  } catch {
    return null
  }
}

const RESERVATION_SOURCES: Readonly<Record<string, string>> = {
  ordinary: "Token limits",
  integration: "Gateway budgets",
}

export function reservationSourceLabel(kind: string): string {
  return RESERVATION_SOURCES[kind] ?? kind
}
