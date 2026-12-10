import { z } from "zod"
import { ShadowAiCatalogue } from "@vindcom/platform-core/schemas/shadow-ai-catalogue"
import type { ShadowAiCatalogueEntryRecord } from "@vindcom/platform-core/enterprise-contracts/shadow-ai"

export const CATALOGUE_NO_STORE = { "Cache-Control": "no-store" } as const

export const CATALOGUE_ENTRY_RESOURCE = "shadow_ai_catalogue_entry"

export const CatalogueEntryBody = z.strictObject({ entry: ShadowAiCatalogue.CustomEntry })

export function catalogueEntryDetails(record: ShadowAiCatalogueEntryRecord): Record<string, string> {
  return { entryId: record.entry.id, source: record.entry.source }
}

export const VERDICT_RESOURCE = "shadow_ai_verdict"

export const FINDING_STATE_RESOURCE = "shadow_ai_finding"

export const SHADOW_AI_ALERT_RECIPIENT_REFUSED = "shadow_ai_alert_recipient_refused"
