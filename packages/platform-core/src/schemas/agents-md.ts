import z from "zod"

export namespace AgentsMd {
  export const MAX_CONTENT_BYTES = 65536
  export const MAX_NAME_LENGTH = 128
  export const MAX_DESCRIPTION_LENGTH = 512
  export const MAX_ROLE_ASSIGNMENTS = 500
  export const PAYLOAD_VERSION = 1
  export const SHA256_PATTERN = /^[0-9a-f]{64}$/

  const BYTE_ORDER_MARK = "﻿"
  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/
  const NUL_CHARACTER = "\u0000"

  export function normaliseContent(raw: string): string {
    const withoutBom = raw.startsWith(BYTE_ORDER_MARK) ? raw.slice(BYTE_ORDER_MARK.length) : raw
    return withoutBom.replace(/\r\n/g, "\n")
  }

  export function contentByteLength(content: string): number {
    return new TextEncoder().encode(content).byteLength
  }

  export function hasControlCharacters(value: string): boolean {
    return CONTROL_CHARACTERS.test(value)
  }

  export const Content = z
    .string()
    .transform(normaliseContent)
    .pipe(
      z
        .string()
        .refine((content) => !content.includes(NUL_CHARACTER), "Content must not contain NUL characters")
        .refine((content) => content.trim().length > 0, "Content must not be empty")
        .refine(
          (content) => contentByteLength(content) <= MAX_CONTENT_BYTES,
          `Content must be at most ${MAX_CONTENT_BYTES} bytes`,
        ),
    )

  export const Name = z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(MAX_NAME_LENGTH)
    .refine((name) => !hasControlCharacters(name), "Name must not contain control characters")

  export const Description = z
    .string()
    .trim()
    .max(MAX_DESCRIPTION_LENGTH)
    .refine((description) => !hasControlCharacters(description), "Description must not contain control characters")

  export const TemplateCreate = z
    .object({
      name: Name,
      description: Description.default(""),
      content: Content,
      isDefault: z.boolean().default(false),
    })
    .strict()
    .meta({ ref: "AgentsMdTemplateCreate" })

  export type TemplateCreate = z.infer<typeof TemplateCreate>

  export const TemplateUpdate = z
    .object({
      name: Name.optional(),
      description: Description.optional(),
      content: Content.optional(),
      isDefault: z.boolean().optional(),
    })
    .strict()
    .refine((update) => Object.values(update).some((value) => value !== undefined), "Nothing to update")
    .meta({ ref: "AgentsMdTemplateUpdate" })

  export type TemplateUpdate = z.infer<typeof TemplateUpdate>

  export const TemplateReference = z.object({ templateId: z.uuid() }).strict()

  export type TemplateReference = z.infer<typeof TemplateReference>

  export const DefaultUpdate = z.object({ templateId: z.uuid().nullable() }).strict()

  export type DefaultUpdate = z.infer<typeof DefaultUpdate>

  export const RoleAssignment = z.object({ roleId: z.uuid(), templateId: z.uuid() }).strict()

  export type RoleAssignment = z.infer<typeof RoleAssignment>

  export const RoleAssignments = z
    .object({ assignments: z.array(RoleAssignment).max(MAX_ROLE_ASSIGNMENTS) })
    .strict()
    .refine(
      (body) => new Set(body.assignments.map((entry) => entry.roleId)).size === body.assignments.length,
      "Each role can appear only once",
    )

  export type RoleAssignments = z.infer<typeof RoleAssignments>

  export const Source = z.enum(["user", "role", "default"])

  export type Source = z.infer<typeof Source>

  export const Payload = z
    .object({
      version: z.literal(PAYLOAD_VERSION),
      name: z.string().min(1).max(MAX_NAME_LENGTH),
      sha256: z.string().regex(SHA256_PATTERN),
      content: z.string().min(1),
    })
    .strict()
    .nullable()
    .meta({ ref: "AgentsMdPayload" })

  export type Payload = z.infer<typeof Payload>

  export const PackEntry = z
    .object({
      name: Name,
      description: Description.default(""),
      content: Content,
      isDefault: z.boolean().default(false),
    })
    .strict()

  export type PackEntry = z.infer<typeof PackEntry>
}
