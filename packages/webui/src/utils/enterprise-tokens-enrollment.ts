import { z } from "zod"

const ENROLLMENT_STORAGE_KEY = "ellmgate:enterprise:enrollment"
const MAX_FIELD_LENGTH = 2048

const Field = z.string().max(MAX_FIELD_LENGTH)

export const EnrollmentConfig = z.strictObject({
  tenantId: Field,
  clientId: Field.min(1),
  adminConsoleUrl: Field,
  scopes: Field,
  discoveryUrl: Field.optional(),
  idpType: Field.optional(),
  redirectUri: Field.optional(),
})

export type EnrollmentConfig = z.infer<typeof EnrollmentConfig>

export function storeEnrollmentConfig(config: EnrollmentConfig): void {
  try {
    localStorage.setItem(ENROLLMENT_STORAGE_KEY, JSON.stringify(config))
  } catch {}
}

export function loadEnrollmentConfig(): EnrollmentConfig | null {
  try {
    const raw = localStorage.getItem(ENROLLMENT_STORAGE_KEY)
    if (!raw) return null
    const parsed = EnrollmentConfig.safeParse(JSON.parse(raw))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function clearEnrollmentConfig(): void {
  try {
    localStorage.removeItem(ENROLLMENT_STORAGE_KEY)
  } catch {}
}
