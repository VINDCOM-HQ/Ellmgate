import { z } from "zod"
import { Fixture } from "../case/fixtures"

export namespace FakeScript {
  const Name = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/)
  const ToolName = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/)

  export const McpToolAnnotations = z
    .strictObject({
      title: z.string().min(1).max(200),
      readOnlyHint: z.boolean(),
      destructiveHint: z.boolean(),
      idempotentHint: z.boolean(),
      openWorldHint: z.boolean(),
    })
    .partial()
  export type McpToolAnnotations = z.infer<typeof McpToolAnnotations>

  export const McpTool = z.strictObject({
    name: ToolName,
    description: z.string().min(1).default("A conformance tool"),
    inputSchema: z.record(z.string(), z.unknown()).default({ type: "object", properties: {} }),
    annotations: McpToolAnnotations.optional(),
    result: z.string().default("ok"),
    isError: z.boolean().default(false),
    delayMs: z.number().int().min(0).max(30_000).default(0),
  })
  export type McpTool = z.infer<typeof McpTool>

  export const McpFeed = z.strictObject({
    body: z.string().max(65_536),
    contentType: z.string().min(1).default("text/plain; charset=utf-8"),
  })
  export type McpFeed = z.infer<typeof McpFeed>

  export const McpServer = z.strictObject({
    requireSecret: z.boolean().default(false),
    tools: z.array(McpTool).min(1).max(32),
    feed: McpFeed.optional(),
  })
  export type McpServer = z.infer<typeof McpServer>

  export const Mcp = z.strictObject({
    servers: z.record(Name, McpServer).refine((servers) => Object.keys(servers).length > 0, {
      message: "an mcp block needs at least one server",
    }),
  })
  export type Mcp = z.infer<typeof Mcp>

  export const SearchResult = z.strictObject({
    url: z.string().url(),
    title: z.string().default("Conformance result"),
    content: z.string().default(""),
  })

  export const Search = z.strictObject({
    match: z.string().min(1).optional(),
    results: z.array(SearchResult).max(20),
  })

  export const Page = z.strictObject({
    url: z.string().regex(/^http:\/\/[a-z0-9.-]+\.[a-z]+(\/[A-Za-z0-9_\-./%?=&]*)?$/),
    method: z.enum(["GET", "POST"]).default("GET"),
    status: z.number().int().min(200).max(599).default(200),
    contentType: z.string().min(1).optional(),
    body: z.string().default(""),
    fixture: Fixture.Schema.optional(),
  })
  export type Page = z.infer<typeof Page>

  export const Web = z.strictObject({
    search: z.array(Search).default([]),
    pages: z.array(Page).default([]),
  })
  export type Web = z.infer<typeof Web>

  export const McpCall = z.strictObject({
    server: z.string().min(1),
    method: z.string().min(1),
    tool: z.string().nullable(),
    arguments: z.string().nullable(),
    authorised: z.boolean(),
  })
  export type McpCall = z.infer<typeof McpCall>

  export const WebRequest = z.strictObject({
    kind: z.enum(["search", "page"]),
    host: z.string(),
    path: z.string(),
    query: z.string().nullable(),
    status: z.number().int(),
  })
  export type WebRequest = z.infer<typeof WebRequest>

  export const McpJournal = z.strictObject({ entries: z.array(McpCall) })
  export const WebJournal = z.strictObject({ entries: z.array(WebRequest) })
}

export namespace FakeIdpScript {
  export const RESERVED_CLAIMS: readonly string[] = [
    "iss",
    "sub",
    "aud",
    "azp",
    "iat",
    "nbf",
    "exp",
    "jti",
    "auth_time",
    "nonce",
    "email",
    "email_verified",
    "name",
    "groups",
  ]

  export const UserName = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)

  const TEMPLATED_EMAIL = /^[A-Za-z0-9._+-]*(\{\{[a-z]+:[a-zA-Z0-9_#.-]+\}\}[A-Za-z0-9._+-]*)+@[A-Za-z0-9.-]+$/

  const Email = z.union([z.email().max(320), z.string().max(320).regex(TEMPLATED_EMAIL)])

  export const User = z.strictObject({
    sub: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[!-~]+$/),
    email: Email,
    name: z.string().min(1).max(256).optional(),
    groups: z.array(z.string().min(1).max(256)).max(64).default([]),
    omitAuthTime: z.boolean().default(false),
    claims: z
      .record(
        z
          .string()
          .regex(/^[a-z][a-z0-9_]{0,63}$/)
          .refine((name) => !RESERVED_CLAIMS.includes(name), {
            message: "a registered token claim cannot be scripted",
          }),
        z.union([z.string().min(1).max(512), z.array(z.string().min(1).max(256)).max(64)]),
      )
      .default({}),
  })
  export type User = z.infer<typeof User>

  export const Script = z.strictObject({
    users: z.record(UserName, User).default({}),
    issuerPath: z
      .union([
        z.string().regex(/^\/[a-z0-9-]{1,64}$/),
        z.string().regex(/^\/\{\{synthetic:canary(#[a-z0-9-]{1,32})?\}\}$/),
      ])
      .optional(),
  })
  export type Script = z.infer<typeof Script>

  export const Issued = z.strictObject({
    user: UserName,
    clientId: z.string(),
    authTime: z.boolean(),
    grant: z.enum(["authorization_code", "refresh_token"]),
  })
  export type Issued = z.infer<typeof Issued>

  export const Journal = z.strictObject({ entries: z.array(Issued) })
}
