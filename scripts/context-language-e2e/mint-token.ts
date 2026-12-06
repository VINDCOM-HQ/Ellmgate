import { LocalTokens } from "../../packages/admin-console/src/lib/server/local-issuer-tokens"

const [tenantId, subject, clientId] = process.argv.slice(2)
const issuer = process.env.ADMIN_CONSOLE_URL
if (!tenantId || !subject || !issuer)
  throw new Error("usage: mint-token.ts <tenantId> <userId> [clientId] with ADMIN_CONSOLE_URL set")

const { token } = await LocalTokens.issueAccessToken({
  issuer,
  subject,
  tenantId,
  groups: [],
  email: `${subject}@example.test`,
  clientId: clientId ?? "ellmgate-webui",
  ttlSeconds: 7200,
  authTime: Math.floor(Date.now() / 1000),
  credentialVersion: 0,
})
process.stdout.write(token)
process.exit(0)
