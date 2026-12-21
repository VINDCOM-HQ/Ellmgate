import { z } from "zod"
import { integrationServiceAccountTable } from "#schema"

const label = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\p{Cc}]+$/u)

export const CreateIntegrationServiceAccount = z.strictObject({ label })

export const UpdateIntegrationServiceAccount = z
  .strictObject({ label: label.optional(), enabled: z.literal(false).optional() })
  .refine((value) => value.label !== undefined || value.enabled !== undefined)

export const integrationServiceAccountFields = {
  id: integrationServiceAccountTable.id,
  label: integrationServiceAccountTable.label,
  enabled: integrationServiceAccountTable.enabled,
  createdAt: integrationServiceAccountTable.createdAt,
  updatedAt: integrationServiceAccountTable.updatedAt,
}
