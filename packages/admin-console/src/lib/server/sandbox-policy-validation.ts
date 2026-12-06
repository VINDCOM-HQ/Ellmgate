import { z } from "zod"
import { SandboxPolicy } from "@vindcom/platform-core/security/sandbox-policy"

const HOST_PATTERN = /^[a-z0-9][a-z0-9.-]*[a-z0-9]$|^[a-z0-9]$/
const NULL_OR_CRLF = /[\u0000\r\n]/

function isValidPath(p: string): boolean {
  if (NULL_OR_CRLF.test(p)) return false
  if (p.startsWith("/")) return true
  if (/^[A-Za-z]:[\\/]/.test(p)) return true
  return false
}

export const scopeSchema = z.enum(["hostname", "group", "user"])
export type Scope = z.infer<typeof scopeSchema>

export const modeSchema = SandboxPolicy.Mode

const allowHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .refine((v) => HOST_PATTERN.test(v), {
    message: "Host must be lowercase alphanumeric with dots/dashes (e.g. api.example.com)",
  })

const allowPathSchema = z.string().min(1).max(4096).refine(isValidPath, {
  message: "Path must be a Unix absolute path (/…) or Windows absolute path (C:\\…); no null bytes or CRLF",
})

const reasonSchema = z.string().max(1000).optional()

export const createSandboxPolicySchema = z.object({
  scope: scopeSchema,
  scopeId: z.string().trim().min(1).max(255),
  mode: modeSchema.default("off"),
  allowNetwork: z.boolean().default(false),
  allowHosts: z.array(allowHostSchema).max(SandboxPolicy.MAX_ALLOW_LIST).default([]),
  allowPaths: z.array(allowPathSchema).max(SandboxPolicy.MAX_ALLOW_LIST).default([]),
  reason: reasonSchema,
})
export type CreateSandboxPolicyBody = z.infer<typeof createSandboxPolicySchema>

export const updateSandboxPolicySchema = z
  .object({
    scope: scopeSchema,
    scopeId: z.string().trim().min(1).max(255),
    mode: modeSchema,
    allowNetwork: z.boolean(),
    allowHosts: z.array(allowHostSchema).max(SandboxPolicy.MAX_ALLOW_LIST),
    allowPaths: z.array(allowPathSchema).max(SandboxPolicy.MAX_ALLOW_LIST),
    reason: reasonSchema,
  })
  .partial()
export type UpdateSandboxPolicyBody = z.infer<typeof updateSandboxPolicySchema>
