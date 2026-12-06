import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { hostAllowed, MISDIRECTED, readJson } from "../upstream/guard"
import { type EntitlementGrants, mintEntitlement } from "./entitlement"

export const ENTERPRISE_KEY_PREFIX = "ELLM-ENTERPRISE-CONFORMANCE-"
export const FIXTURE_DIR = join("packages", "admin-console", "src", "lib", "server", "activation-contract-fixtures")

type Tier = "community" | "enterprise"

type TenantRecord = { readonly tenantId: string; readonly tier: Tier }

const RegisterBody = z.object({ tenantId: z.string().uuid(), tenantName: z.string(), registrationToken: z.string() })
const ActivateBody = z.object({ licenseKey: z.string().min(1) }).passthrough()

export type ActivationOptions = {
  readonly repoRoot: string
  readonly port: number
  readonly privateKeyPem: string
  readonly tenantsFile: string | null
  readonly grants: EntitlementGrants
}

const SavedTenants = z.record(
  z.string(),
  z.object({ tenantId: z.string().uuid(), tier: z.enum(["community", "enterprise"]) }),
)

const Features = z.record(z.string(), z.unknown())

function fixtureData(repoRoot: string, name: string): Record<string, unknown> {
  const parsed = z
    .object({ data: z.record(z.string(), z.unknown()) })
    .parse(JSON.parse(readFileSync(join(repoRoot, FIXTURE_DIR, name), "utf8")))
  return parsed.data
}

function envelope(data: unknown, status = 200): Response {
  return Response.json({ data }, { status, headers: { "cache-control": "no-store" } })
}

export class FakeActivation {
  private readonly tenants = new Map<string, TenantRecord>()
  private server: ReturnType<typeof Bun.serve> | null = null
  private readonly features: Readonly<Record<Tier, Record<string, unknown>>>

  constructor(private readonly options: ActivationOptions) {
    this.features = {
      community: Features.parse(fixtureData(options.repoRoot, "activate-community.json").features),
      enterprise: Features.parse(fixtureData(options.repoRoot, "activate.json").features),
    }
  }

  get url(): string {
    if (this.server === null) throw new Error("the fake activation server is not running")
    return `http://127.0.0.1:${this.server.port}`
  }

  start(): void {
    this.restore()
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.options.port,
      fetch: (request) => this.handle(request),
    })
  }

  private restore(): void {
    const file = this.options.tenantsFile
    if (file === null || !existsSync(file)) return
    const saved = SavedTenants.safeParse(JSON.parse(readFileSync(file, "utf8")))
    if (!saved.success) return
    for (const [apiKey, record] of Object.entries(saved.data)) this.tenants.set(apiKey, { ...record })
  }

  private persist(): void {
    const file = this.options.tenantsFile
    if (file === null) return
    writeFileSync(file, JSON.stringify(Object.fromEntries(this.tenants)), { mode: 0o600 })
  }

  stop(): void {
    this.server?.stop(true)
    this.server = null
  }

  private apiKeyOf(request: Request): string {
    return (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")
  }

  private setTier(apiKey: string, tenant: TenantRecord, tier: Tier): TenantRecord {
    const updated = { ...tenant, tier }
    this.tenants.set(apiKey, updated)
    this.persist()
    return updated
  }

  private licence(tenant: TenantRecord, name: string, tier: Tier): Record<string, unknown> {
    return {
      ...fixtureData(this.options.repoRoot, name),
      tenantId: tenant.tenantId,
      tier,
      features: this.features[tier],
    }
  }

  private async handle(request: Request): Promise<Response> {
    if (!hostAllowed(request, this.options.port)) return MISDIRECTED()
    const path = new URL(request.url).pathname
    if (request.method === "POST" && path === "/api/v1/license/register") {
      const body = RegisterBody.safeParse(await readJson(request))
      if (!body.success) return envelope({ error: "invalid register body" }, 400)
      const tenantApiKey = `ellmgate_${randomBytes(32).toString("hex")}`
      this.tenants.set(tenantApiKey, { tenantId: body.data.tenantId, tier: "community" })
      this.persist()
      return envelope({ tenantId: body.data.tenantId, tenantApiKey })
    }
    if (request.method === "POST" && path === "/api/v1/license/activate-community") {
      const body = RegisterBody.partial().safeParse(await readJson(request))
      const tenantId = body.success ? body.data.tenantId : undefined
      if (tenantId === undefined) return envelope({ error: "tenantId is required" }, 400)
      const tenantApiKey = `ellmgate_${randomBytes(32).toString("hex")}`
      const tenant: TenantRecord = { tenantId, tier: "community" }
      this.tenants.set(tenantApiKey, tenant)
      this.persist()
      return envelope({
        ...this.licence(tenant, "activate-community.json", "community"),
        licenseKey: `ELLM-COMMUNITY-${randomBytes(8).toString("hex")}`,
        tenantApiKey,
      })
    }
    const apiKey = this.apiKeyOf(request)
    const tenant = this.tenants.get(apiKey)
    if (tenant === undefined) return Response.json({ error: "unknown tenant api key" }, { status: 401 })
    return this.tenantRoute(request, path, apiKey, tenant)
  }

  private async tenantRoute(request: Request, path: string, apiKey: string, tenant: TenantRecord): Promise<Response> {
    if (request.method === "POST" && path === "/api/v1/license/activate") {
      const body = ActivateBody.safeParse(await readJson(request))
      if (!body.success || !body.data.licenseKey.startsWith(ENTERPRISE_KEY_PREFIX)) {
        return Response.json({ error: "This licence key is not valid." }, { status: 400 })
      }
      return envelope(this.licence(this.setTier(apiKey, tenant, "enterprise"), "activate.json", "enterprise"))
    }
    if (request.method === "POST" && path === "/api/v1/license/deactivate") {
      this.setTier(apiKey, tenant, "community")
      return envelope({ success: true })
    }
    if (path === "/api/v1/license/status") return envelope(this.licence(tenant, "status.json", tenant.tier))
    if (path === "/api/v1/license/heartbeat")
      return envelope({ ...fixtureData(this.options.repoRoot, "heartbeat.json"), features: this.features[tenant.tier] })
    if (path === "/api/v1/license/verify")
      return envelope({ ...fixtureData(this.options.repoRoot, "verify.json"), tier: tenant.tier })
    if (request.method === "POST" && path === "/api/v1/entitlement/token") {
      return envelope(
        mintEntitlement({
          privateKeyPem: this.options.privateKeyPem,
          tenantId: tenant.tenantId,
          now: Date.now(),
          kid: "conformance",
          tier: tenant.tier,
          grants: this.options.grants,
        }),
      )
    }
    return Response.json({ error: "not found" }, { status: 404 })
  }
}
