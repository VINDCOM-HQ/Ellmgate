import { SessionStore } from "../../packages/admin-console/src/lib/server/session-store"

const [tenantId, userId] = process.argv.slice(2)
if (!tenantId || !userId) throw new Error("usage: mint-console-session.ts <tenantId> <idpUserId> with REDIS_URL set")

const session = await SessionStore.create({
  tenantId,
  userId,
  email: `${userId}@example.test`,
  displayName: "Live Non Admin",
  groups: [],
  directoryId: tenantId,
  idpType: "oidc",
  idpToken: "live-non-admin-token",
  idpTokenExp: Math.floor(Date.now() / 1000) + 3600,
  refreshToken: null,
  clientIp: "127.0.0.1",
})
process.stdout.write(JSON.stringify({ sessionId: session.id, csrfToken: session.csrfToken }))
process.exit(0)
