import { z } from "zod"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { needsGroups } from "#lib/policy-controls/controls-view.ts"

export const CONTROLLED_POLICY_TYPES: readonly string[] = ["tool", "tool_permission"]

function problemOf(error: unknown): string {
  return error instanceof z.ZodError
    ? (error.issues[0]?.message ?? "Not a valid control")
    : error instanceof Error
      ? error.message
      : "Not a valid control"
}

export const PolicyControlsInput = z
  .array(z.unknown())
  .max(PolicyCapabilities.CONTROLS.length)
  .transform((entries, ctx) =>
    entries.flatMap((entry, index) => {
      try {
        return [PolicyCapabilities.parseControl(entry)]
      } catch (error) {
        ctx.addIssue({ code: "custom", path: [index], message: problemOf(error) })
        return []
      }
    }),
  )
  .superRefine((controls, ctx) => {
    controls.forEach((control, index) => {
      if (controls.findIndex((other) => other.id === control.id) !== index) {
        ctx.addIssue({ code: "custom", path: [index, "id"], message: "A policy can hold each control once" })
      }
      if (needsGroups(control)) {
        ctx.addIssue({ code: "custom", path: [index, "params", "groups"], message: "Choose at least one file group" })
      }
    })
  })

export type PolicyControlsInput = z.infer<typeof PolicyControlsInput>

export const PolicyOnBlockInput = PolicyBlock.OnBlock

export function assertControlsAllowed(type: string, controls: readonly unknown[]): void {
  if (controls.length > 0 && !CONTROLLED_POLICY_TYPES.includes(type)) {
    throw validationError("controls", "Organisation controls belong on tool access policies")
  }
}
