import { sql, type SQL } from "drizzle-orm"
import type { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { enrollmentActivationTable } from "#schema"

export function attestationStateSql(): SQL<EnrollmentToken.AttestationState> {
  const a = enrollmentActivationTable
  return sql<EnrollmentToken.AttestationState>`(CASE
    WHEN ${a.makThumbprint} IS NOT NULL AND ${a.makProtection} = 'tpm' THEN 'attested_tpm'
    WHEN ${a.makThumbprint} IS NOT NULL THEN 'attested_software'
    WHEN ${a.scope} = 'user' THEN 'user_enrolled'
    WHEN lower(${a.platform}) = 'windows' THEN 'attestable'
    ELSE 'non_windows'
  END)`
}
