import type { ToolFailureCode } from "@ellmgate-ai/util/tool-denial"
import type { ToolCallProgress, ToolMetadata } from "@ellmgate-ai/sdk"

export function toolStateMetadata(progress: ToolCallProgress | undefined): ToolMetadata | undefined {
  if (progress?.status === "succeeded" || progress?.status === "failed") return progress.metadata
  return undefined
}

export function toolStateOutput(progress: ToolCallProgress | undefined): string | undefined {
  if (!progress || progress.status !== "succeeded") return undefined
  return progress.output
}

export function toolStateInput(progress: ToolCallProgress | undefined): Record<string, unknown> {
  return progress?.input ?? {}
}

export interface ToolStateFailure {
  readonly message: string
  readonly failure: ToolFailureCode
  readonly feedback?: string
}

export function toolStateFailure(progress: ToolCallProgress | undefined): ToolStateFailure | undefined {
  if (progress?.status !== "failed") return undefined
  return progress.feedback === undefined
    ? { message: progress.errorMessage, failure: progress.failure }
    : { message: progress.errorMessage, failure: progress.failure, feedback: progress.feedback }
}

export function toolStateTitle(progress: ToolCallProgress | undefined): string | undefined {
  if (progress?.status === "succeeded" || progress?.status === "running") return progress.title
  return undefined
}
