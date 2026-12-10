import type { ToolFailureCode } from "@ellmgate-ai/util/tool-denial"
import type { ToolCallProgress, ToolMetadata } from "@ellmgate-ai/sdk"
import type { ToolRefusalSource } from "@ellmgate-ai/sdk/refusal-text"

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
  readonly refusalSource?: ToolRefusalSource
  readonly policyDetail?: string
}

export function toolStateFailure(progress: ToolCallProgress | undefined): ToolStateFailure | undefined {
  if (progress?.status !== "failed") return undefined
  return {
    message: progress.errorMessage,
    failure: progress.failure,
    ...(progress.feedback === undefined ? {} : { feedback: progress.feedback }),
    ...(progress.refusalSource === undefined ? {} : { refusalSource: progress.refusalSource }),
    ...(progress.policyDetail === undefined ? {} : { policyDetail: progress.policyDetail }),
  }
}

export function toolStateTitle(progress: ToolCallProgress | undefined): string | undefined {
  if (progress?.status === "succeeded" || progress?.status === "running") return progress.title
  return undefined
}
