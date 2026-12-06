import { mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, MEMBER_USER_ID } from "#lib/server/route-access.test-fixture.ts"
import { createSessionAccess, type SessionAuthContext } from "#lib/server/session-route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualHttp from "#lib/server/session-export/http.ts"
import * as actualService from "#lib/server/session-export/service.ts"
import * as actualManage from "#lib/server/session-export/manage.ts"
import { parseExportId } from "#lib/server/session-export/access.ts"

export const HOME_EXPORT_ID = "e1000000-0000-4000-8000-000000000001"
export const FOREIGN_EXPORT_ID = "e9000000-0000-4000-8000-000000000009"

interface FakeExport {
  readonly id: string
  readonly tenantId: string
  readonly ownerUserId: string
}

export const sessionExportAccess = createSessionAccess()

export const sessionExportCalls: Array<{ operation: string; tenantId: string; userId: string; id?: string }> = []

const exportsTable: readonly FakeExport[] = [
  { id: HOME_EXPORT_ID, tenantId: HOME_TENANT_ID, ownerUserId: MEMBER_USER_ID },
  { id: FOREIGN_EXPORT_ID, tenantId: FOREIGN_TENANT_ID, ownerUserId: MEMBER_USER_ID },
]

interface FakeContext {
  readonly auth: SessionAuthContext
  readonly actor: { readonly userId: string; readonly isAdmin: boolean; readonly tenantId: string }
  readonly edition: { readonly enterprise: boolean }
}

function visibleExport(ctx: FakeContext, rawId: string | undefined, operation: string): FakeExport {
  const id = parseExportId(rawId)
  sessionExportCalls.push({ operation, tenantId: ctx.auth.tenantId, userId: ctx.auth.userId, id })
  const row = exportsTable.find(
    (candidate) =>
      candidate.id === id &&
      candidate.tenantId === ctx.auth.tenantId &&
      (candidate.ownerUserId === ctx.actor.userId || ctx.actor.isAdmin),
  )
  if (!row) throw new ApiError(404, "Session export not found")
  return row
}

export function installSessionExportRouteMocks(): void {
  mock.module("#lib/server/auth.ts", () => ({
    ...actualAuth,
    requireAuth: sessionExportAccess.requireAuth,
    requireRole: sessionExportAccess.requireRole,
  }))
  mock.module("#lib/server/session-export/http.ts", () => ({
    ...actualHttp,
    buildContext: async (auth: SessionAuthContext, request: Request) => ({
      auth,
      request,
      actor: {
        tenantId: auth.tenantId,
        userId: auth.userId,
        isAdmin: sessionExportAccess.current()?.flags.manage_platform === true,
        isContentReader: sessionExportAccess.current()?.flags.view_observability_content === true,
      },
      audit: { tenantId: auth.tenantId, userId: auth.userId },
      policy: { audience: "tenant" },
      edition: { enterprise: true },
      now: new Date(),
    }),
    record: async () => undefined,
  }))
  mock.module("#lib/server/session-export/service.ts", () => ({
    ...actualService,
    getExportDetail: async (ctx: FakeContext, rawId: string | undefined) => {
      const row = visibleExport(ctx, rawId, "view")
      return { id: row.id }
    },
    readExportContent: async (ctx: FakeContext, rawId: string | undefined) => {
      const row = visibleExport(ctx, rawId, "read_content")
      return { id: row.id, content: "sealed" }
    },
  }))
  mock.module("#lib/server/session-export/manage.ts", () => ({
    ...actualManage,
    patchExport: async (ctx: FakeContext, rawId: string | undefined) => {
      const row = visibleExport(ctx, rawId, "update")
      return { id: row.id, updated: [] }
    },
    deleteExport: async (ctx: FakeContext, rawId: string | undefined) => {
      visibleExport(ctx, rawId, "delete")
    },
    revokeExport: async (ctx: FakeContext, rawId: string | undefined) => {
      const row = visibleExport(ctx, rawId, "revoke")
      return { id: row.id, revoked: true, revokedAt: "2026-11-17T01:30:00Z" }
    },
    setLegalHold: async (ctx: FakeContext, rawId: string | undefined, body: unknown) => {
      const row = visibleExport(ctx, rawId, "legal_hold")
      const hold = (body as { hold?: unknown } | null)?.hold
      if (typeof hold !== "boolean") throw new ApiError(400, "hold must be a boolean")
      return { id: row.id, legalHold: hold }
    },
  }))
}

export function resetSessionExportCalls(): void {
  sessionExportCalls.length = 0
}
