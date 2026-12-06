import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"

export const POLICY: SessionExport.Policy = {
  enabled: true,
  maxBundleBytes: 10 * 1024 * 1024,
  defaultTtlDays: 30,
  maxTtlDays: 90,
  allowedPurposes: ["colleague", "support"],
  audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
  supportRoleIds: [],
  includeReasoning: false,
  toolOutput: "truncated",
  secretHandling: "redact",
  ownerCanDelete: true,
  adminContentAccess: "full",
}

export const PREVIEW: SessionExportApi.Preview = {
  previewId: "0123456789abcdef0123456789abcdef",
  expiresAt: "1970-01-01T00:16:40.000Z",
  title: "Fix the build",
  bytes: 2048,
  stats: { messages: 4, parts: 9, toolCalls: 2, diffs: 1, durationMs: 1200 },
  redaction: { scanner: "ellmgate-dlp", version: "1", counts: { aws_key: 2, jwt: 0, github_token: 3 }, total: 5 },
  includesReasoning: false,
  toolOutput: "truncated",
  truncatedToolOutputs: 1,
  omittedAttachments: 0,
}

export const SUMMARY: SessionExportApi.Summary = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Fix the build",
  tag: null,
  purpose: "colleague",
  origin: "engine",
  owner: { id: "22222222-2222-4222-8222-222222222222", displayName: "Alex Citizen", email: "alex@example.test" },
  status: "live",
  legalHold: false,
  injectionSuspected: false,
  createdAt: "2026-10-01T00:00:00.000Z",
  expiresAt: "2026-10-31T00:00:00.000Z",
  revokedAt: null,
  bundleBytes: 2048,
  stats: { messages: 4, parts: 9, toolCalls: 2, diffs: 1 },
  producer: { surface: "desktop", version: "1.0.0" },
  redactionCounts: {},
  audience: { users: 1, roles: 0, departments: 0, access: "view" },
  permissions: {
    via: "grant",
    readContent: true,
    update: false,
    revoke: false,
    delete: false,
    legalHold: false,
    accessLog: false,
  },
}
