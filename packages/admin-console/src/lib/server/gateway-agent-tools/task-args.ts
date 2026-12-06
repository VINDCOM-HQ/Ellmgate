import { z } from "zod"
import { issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"

export const taskArgsSchema = z
  .object({
    description: z.string().min(1).max(512),
    prompt: z.string().min(1).max(100_000).optional(),
    subagent_type: z.string().min(1).max(128),
  })
  .transform((data) => ({
    description: data.description.trim(),
    subagent_type: data.subagent_type.trim(),
    prompt: data.prompt?.trim() || data.description.trim(),
  }))

export type TaskToolArgs = z.infer<typeof taskArgsSchema>

export function parseTaskToolArguments(rawArguments: string): TaskToolArgs {
  let json: unknown
  try {
    json = JSON.parse(rawArguments)
  } catch {
    throw validationError("arguments", "Task arguments must be valid JSON")
  }
  const result = taskArgsSchema.safeParse(json)
  if (!result.success) {
    throw issuesValidationError(result.error)
  }
  return result.data
}
