import z from "zod"

export namespace TrustedCa {
  export const LIMITS = {
    maxCertificates: 10,
    maxPemLength: 16384,
    lineWidth: 64,
  } as const

  export const PemErrorCode = z.enum(["invalid", "multiple", "length"])
  export type PemErrorCode = z.infer<typeof PemErrorCode>

  export type Result =
    | { readonly ok: true; readonly value: string }
    | { readonly ok: false; readonly error: PemErrorCode }

  const HEADER = "-----BEGIN CERTIFICATE-----"
  const FOOTER = "-----END CERTIFICATE-----"
  const ASCII_WHITESPACE_EDGES = /^[ \t\n\f\r]+|[ \t\n\f\r]+$/g
  const ASCII = /^[\x00-\x7f]*$/
  const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

  function fail(error: PemErrorCode): Result {
    return { ok: false, error }
  }

  function wrap(body: string): string {
    const lines: string[] = []
    for (let index = 0; index < body.length; index += LIMITS.lineWidth) {
      lines.push(body.slice(index, index + LIMITS.lineWidth))
    }
    return lines.join("\n")
  }

  export function canonicalisePem(input: string): Result {
    if (input.length > LIMITS.maxPemLength) return fail("length")
    if (!ASCII.test(input)) return fail("invalid")
    const text = input.replaceAll("\r\n", "\n").replace(ASCII_WHITESPACE_EDGES, "")
    if (text.split("-----BEGIN").length > 2) return fail("multiple")
    if (!text.startsWith(`${HEADER}\n`) || !text.endsWith(`\n${FOOTER}`)) return fail("invalid")
    const body = text.slice(HEADER.length + 1, text.length - FOOTER.length - 1).replaceAll("\n", "")
    if (body.length === 0 || body.length % 4 !== 0 || !BASE64.test(body)) return fail("invalid")
    return { ok: true, value: `${HEADER}\n${wrap(body)}\n${FOOTER}\n` }
  }

  export const Pem = z.string().transform((value, ctx) => {
    const result = canonicalisePem(value)
    if (result.ok) return result.value
    ctx.addIssue({
      code: "custom",
      message: `Certificate is not valid PEM (${result.error})`,
      params: { code: result.error },
    })
    return z.NEVER
  })

  export const PemList = z
    .array(Pem)
    .min(1)
    .max(LIMITS.maxCertificates)
    .transform((entries) => [...new Set(entries)])

  export const Summary = z.strictObject({
    subject: z.string(),
    issuer: z.string(),
    fingerprintSha256: z.string(),
    notBefore: z.string(),
    notAfter: z.string(),
  })
  export type Summary = z.infer<typeof Summary>

  export const Settings = z.strictObject({
    certificates: z.array(z.strictObject({ pem: z.string(), summary: Summary.nullable(), usable: z.boolean() })),
    updatedAt: z.string().nullable(),
  })
  export type Settings = z.infer<typeof Settings>

  export const Update = z.strictObject({
    certificates: z.array(z.string()).max(100),
  })
  export type Update = z.infer<typeof Update>

  export const RejectionCode = z.enum([
    "ca_unparseable",
    "ca_too_large",
    "ca_too_many",
    "ca_not_ca",
    "ca_expired",
    "ca_not_yet_valid",
  ])
  export type RejectionCode = z.infer<typeof RejectionCode>

  export const Rejection = z.object({
    code: RejectionCode,
    index: z.number().int().nonnegative().nullable(),
  })
  export type Rejection = z.infer<typeof Rejection>
}
