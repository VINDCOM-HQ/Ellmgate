import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import { randomBytes, randomUUID } from "node:crypto"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { bindRequestClientAddress } from "#lib/server/client-address.ts"
import {
  createScratchDatabase,
  scratchDatabaseName,
  scratchPostgresAvailable,
  type ScratchDatabase,
} from "#lib/server/scratch-postgres.test-fixture.ts"
import type { AuthContext } from "./auth"

process.env.ENCRYPTION_KEY ??= randomBytes(32).toString("hex")
process.env.ADMIN_CONSOLE_URL ??= "http://localhost:5173"
process.env.GATEWAY_URL ??= "https://gateway.example.invalid"

const available = await scratchPostgresAvailable()
if (!available) console.warn("[audit attribution postgres] skipped: needs a local throwaway Postgres test DATABASE_URL")

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, error: () => {}, warn: () => {}, debug: () => {} },
}))

const SYSTEM_ACTOR = "00000000-0000-0000-0000-000000000000"

type Person = { readonly id: string; readonly subject: string; readonly email: string }
type StoredRow = {
  readonly actor_id: string
  readonly actor_email: string | null
  readonly details: Record<string, unknown>
}

let scratch: ScratchDatabase | undefined
let Audit: typeof import("./audit")
let auditAuthEvent: typeof import("./auth").auditAuthEvent
let tenant = ""
let foreign = ""
let owner: Person = { id: "", subject: "", email: "" }

function sql() {
  if (!scratch) throw new Error("scratch database missing")
  return scratch.sql
}

async function insertTenant(label: string): Promise<string> {
  const id = randomUUID()
  await sql()`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${id}, ${label}, ${`${label}-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
  `
  return id
}

async function insertPerson(
  tenantId: string,
  options: { readonly owner?: boolean; readonly subject?: (email: string) => string },
): Promise<Person> {
  const id = randomUUID()
  const email = `${id}@example.test`
  const subject = options.subject ? options.subject(email) : `local:${email}`
  const source = subject.startsWith("local:") ? "local" : "oidc"
  await sql()`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name", "auth_source", "is_owner")
    VALUES (${id}, ${tenantId}, ${subject}, ${subject}, ${email}, ${"Person"}, ${source}, ${options.owner ?? false})
  `
  return { id, subject, email }
}

function principal(
  person: Person,
  userId: string,
  subjectSpace: NonNullable<AuthContext["subjectSpace"]>,
  extra: Partial<AuthContext> = {},
): AuthContext {
  return { tenantId: tenant, userId, subjectSpace, email: person.email, roles: [], session: null, ...extra }
}

function mutation(path: string): Request {
  const request = new Request(`http://localhost:5173${path}`, { method: "PUT" })
  bindRequestClientAddress(request, "203.0.113.20")
  return request
}

async function rowFor(path: string): Promise<StoredRow> {
  const rows = await sql()<StoredRow[]>`
    SELECT "actor_id"::text AS actor_id, "actor_email", "details" FROM "audit_trail"
    WHERE "tenant_id" = ${tenant} AND "details" ->> 'path' = ${path}
  `
  expect(rows.length).toBe(1)
  return rows[0]!
}

async function rowByReason(reason: string): Promise<StoredRow> {
  const rows = await sql()<StoredRow[]>`
    SELECT "actor_id"::text AS actor_id, "actor_email", "details" FROM "audit_trail"
    WHERE "tenant_id" = ${tenant} AND "resource" = 'auth' AND "details" ->> 'reason' = ${reason}
  `
  expect(rows.length).toBe(1)
  return rows[0]!
}

function uniquePath(label: string): string {
  return `/api/v1/branding/${label}-${randomUUID()}`
}

describe.skipIf(!available)("audit actor attribution through the route writer (real Postgres)", () => {
  beforeAll(async () => {
    scratch = await createScratchDatabase(scratchDatabaseName("audit_actor"), () => true)
    await scratch.migrate()
    process.env.DATABASE_URL = scratch.url
    Audit = await import("./audit")
    auditAuthEvent = (await import("./auth")).auditAuthEvent
    tenant = await insertTenant("deployment")
    foreign = await insertTenant("foreign-control")
    owner = await insertPerson(tenant, { owner: true })
  }, 180_000)

  afterAll(async () => {
    await scratch?.drop()
  }, 60_000)

  test("the owner's browser session records the owner's user id, never the tenant id", async () => {
    const path = uniquePath("owner-session")
    await Audit.auditLog(principal(owner, owner.subject, "idp"), mutation(path), 200)

    const row = await rowFor(path)
    expect(row.actor_id).toBe(owner.id)
    expect(row.actor_id).not.toBe(tenant)
    expect(row.actor_email).toBe(owner.email)
    expect(row.details.subject).toBe(owner.subject)
  })

  test("a non-owner local session records that user's id", async () => {
    const member = await insertPerson(tenant, {})
    const path = uniquePath("member-session")
    await Audit.auditLog(principal(member, member.subject, "idp"), mutation(path), 200)

    expect((await rowFor(path)).actor_id).toBe(member.id)
  })

  test("an app-token caller, whose token subject is the user id, records the same user id", async () => {
    const path = uniquePath("owner-bearer")
    await Audit.auditLog(
      principal(owner, owner.id, "console", { roleSubjectId: owner.subject, clientId: "ellmgate-tui" }),
      mutation(path),
      200,
    )

    const row = await rowFor(path)
    expect(row.actor_id).toBe(owner.id)
    expect(row.details.subject).toBeUndefined()
  })

  test("an identity provider subject that is itself a uuid resolves to the user row id", async () => {
    const objectId = randomUUID()
    const admin = await insertPerson(tenant, { subject: () => objectId })
    const path = uniquePath("idp-session")
    await Audit.auditLog(principal(admin, objectId, "idp"), mutation(path), 200)

    const row = await rowFor(path)
    expect(row.actor_id).toBe(admin.id)
    expect(row.details.subject).toBe(objectId)
  })

  test("an identity provider subject that equals another user's console id is never attributed to that user", async () => {
    const path = uniquePath("idp-subject-equals-console-id")
    await Audit.auditLog(principal(owner, owner.id, "idp"), mutation(path), 200)

    const row = await rowFor(path)
    expect(row.actor_id).not.toBe(owner.id)
    expect(row.actor_id).toBe(SYSTEM_ACTOR)
    expect(row.details.subject).toBe(owner.id)
  })

  test("a refused owner request records the owner's user id on the denial row", async () => {
    const path = uniquePath("owner-denied")
    await Audit.auditLogAccessDenial({
      request: mutation(path),
      status: 403,
      auth: { tenantId: tenant, userId: owner.subject, subjectSpace: "idp", email: owner.email },
      requiredPermission: "admin",
    })

    expect((await rowFor(path)).actor_id).toBe(owner.id)
  })

  test("an unauthenticated denial records the system actor, not the tenant id", async () => {
    const path = uniquePath("anonymous-denied")
    await Audit.auditLogAccessDenial({ request: mutation(path), status: 403 })

    const row = await rowFor(path)
    expect(row.actor_id).toBe(SYSTEM_ACTOR)
    expect(row.actor_id).not.toBe(tenant)
  })

  test("a subject with no user row records the system actor and keeps the subject in details", async () => {
    const stranger = { id: randomUUID(), subject: "local:stranger@example.test", email: "stranger@example.test" }
    const path = uniquePath("unknown-subject")
    await Audit.auditLog(principal(stranger, stranger.subject, "idp"), mutation(path), 200)

    const row = await rowFor(path)
    expect(row.actor_id).toBe(SYSTEM_ACTOR)
    expect(row.details.subject).toBe(stranger.subject)
  })

  test("a user of a foreign tenant (negative control) is never named as the actor here", async () => {
    const outsider = await insertPerson(foreign, {})
    const path = uniquePath("foreign-subject")
    await Audit.auditLog(principal(outsider, outsider.subject, "idp"), mutation(path), 200)

    const row = await rowFor(path)
    expect(row.actor_id).not.toBe(outsider.id)
    expect(row.actor_id).toBe(SYSTEM_ACTOR)
  })

  test("the owner's sign-in event records the owner's user id", async () => {
    const reason = `owner-login-${randomUUID()}`
    await auditAuthEvent("login", {
      tenantId: tenant,
      userId: owner.subject,
      subjectSpace: "idp",
      email: owner.email,
      reason,
      ip: "203.0.113.20",
    })

    const row = await rowByReason(reason)
    expect(row.actor_id).toBe(owner.id)
    expect(row.actor_email).toBe(owner.email)
  })
})
