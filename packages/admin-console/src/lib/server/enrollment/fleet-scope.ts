import { isNull, ne, or, type SQL } from "drizzle-orm"
import { enrollmentActivationTable } from "#schema"

import { BOT_REPLICA_SCOPE } from "./device-proof"

export { BOT_REPLICA_SCOPE }

export function notBotReplica(): SQL | undefined {
  return or(isNull(enrollmentActivationTable.scope), ne(enrollmentActivationTable.scope, BOT_REPLICA_SCOPE))
}
