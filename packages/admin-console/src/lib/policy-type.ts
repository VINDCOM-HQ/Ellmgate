import { z } from "zod"
import { ATTACHMENT_POLICY_TYPE } from "./attachment-policy"
import { CONTENT_FILTER_POLICY_TYPE } from "./content-filter-form"

export const POLICY_TYPES = [
  "tool",
  "file",
  "directory",
  "model",
  "custom",
  "tool_permission",
  CONTENT_FILTER_POLICY_TYPE,
  ATTACHMENT_POLICY_TYPE,
] as const

export const PolicyType = z.enum(POLICY_TYPES)
export type PolicyType = z.infer<typeof PolicyType>
