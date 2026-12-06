import { z } from "zod"
import { Page } from "@vindcom/platform-core/http/page"
import { GatewayRecordsApi } from "@vindcom/platform-core/internal-api/gateway-records"

export const DLP_EVENT_CATEGORIES = GatewayRecordsApi.DLP_EVENT_CATEGORIES

export const DlpEventIngest = GatewayRecordsApi.DlpEvent

export type DlpEventIngest = z.infer<typeof DlpEventIngest>

const MAX_DAYS = 400
const DEFAULT_DAYS = 30

export const DlpEventListQuery = z.strictObject({
  days: Page.digits(DEFAULT_DAYS).pipe(z.number().int().min(1).max(MAX_DAYS)),
  category: z.enum(DLP_EVENT_CATEGORIES).optional(),
  ...Page.queryShape({ defaultLimit: 200, maxLimit: 500 }),
})

export type DlpEventListQuery = z.infer<typeof DlpEventListQuery>
