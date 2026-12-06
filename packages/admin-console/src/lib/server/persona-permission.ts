import { z } from "zod"
import { Policy } from "@vindcom/platform-core/schemas/policy"

export const PersonaPermissionInput = z.record(
  z.string().trim().min(1).max(256),
  z.union([Policy.Action, z.record(z.string().trim().min(1).max(1024), Policy.Action)]),
)
