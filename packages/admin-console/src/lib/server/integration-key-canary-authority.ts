import { requireRole } from "#lib/server/auth.ts"

export const CANARY_PLANTING_DEFAULT = true

export async function requireCanaryPlantingAuthority(
  request: Request,
  current: boolean,
  requested: boolean | undefined,
): Promise<void> {
  if (requested === undefined || requested === current) return
  await requireRole(request, "manage_security")
}
