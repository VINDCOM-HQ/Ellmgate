import { afterAll, describe, expect, test } from "bun:test"
import { testAuditSigningKeyEnc } from "#lib/server/audit-signing-keys.test-support.ts"
import { randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import postgres from "postgres"

const SCRATCH_DB = `admin_console_test_agentsmd_resolve_${randomBytes(6).toString("hex")}`

function baseUrl(): URL | undefined {
  try {
    return new URL(process.env.DATABASE_URL ?? "")
  } catch {
    return undefined
  }
}

function urlFor(name: string): string {
  const url = baseUrl()
  if (!url) throw new Error("DATABASE_URL is not configured")
  url.pathname = `/${name}`
  return url.toString()
}

async function serverReachable(): Promise<boolean> {
  if (!/test/i.test(baseUrl()?.pathname ?? "")) return false
  const sql = postgres(urlFor("postgres"), { max: 1, connect_timeout: 3 })
  try {
    await sql`SELECT 1`
    return true
  } catch {
    return false
  } finally {
    await sql.end()
  }
}

const available = existsSync(join(process.cwd(), "migrations")) && (await serverReachable())

if (!available) {
  console.warn("[agents-md.postgres] skipped: needs a reachable test Postgres and cwd = packages/admin-console")
}

const TENANT = randomUUID()
const OTHER_TENANT = randomUUID()
const ADA = { id: randomUUID(), subject: "sub-ada" }
const BEN = { id: randomUUID(), subject: "sub-ben" }
const CY = { id: randomUUID(), subject: "sub-cy" }
const ROLE_ENG = randomUUID()
const ROLE_OPS = randomUUID()
const ROLE_SUBJECTS = randomUUID()
const FOREIGN_ROLE = randomUUID()

async function seed(sql: postgres.Sql): Promise<void> {
  for (const id of [TENANT, OTHER_TENANT]) {
    await sql`
      INSERT INTO tenant (id, name, slug, entra_directory_id, idp_directory_id, audit_signing_key_enc)
      VALUES (${id}, ${`AGENTS.md ${id}`}, ${`agents-md-${id}`}, ${id}, ${id}, ${await testAuditSigningKeyEnc()})
    `
  }
  for (const user of [ADA, BEN, CY]) {
    await sql`
      INSERT INTO "user" (id, tenant_id, entra_object_id, idp_user_id, email, display_name, enabled)
      VALUES (${user.id}, ${TENANT}, ${user.subject}, ${user.subject}, ${`${user.subject}@example.test`}, ${user.subject}, true)
    `
  }
  await sql`
    INSERT INTO role (id, tenant_id, name, idp_group_ids, applicability) VALUES
      (${ROLE_ENG}, ${TENANT}, 'Engineering', ${sql.json(["grp-eng"])}, 'explicit_groups'),
      (${ROLE_OPS}, ${TENANT}, 'Operations', ${sql.json(["grp-ops"])}, 'explicit_groups'),
      (${ROLE_SUBJECTS}, ${TENANT}, 'Named people', ${sql.json([])}, 'explicit_subjects'),
      (${FOREIGN_ROLE}, ${OTHER_TENANT}, 'Foreign', ${sql.json([])}, 'explicit_groups')
  `
  await sql`
    INSERT INTO role_subject_assignment (tenant_id, role_id, subject_id, status, source, assigned_by, reason) VALUES
      (${TENANT}, ${ROLE_SUBJECTS}, ${CY.subject}, 'revoked', 'manual', 'test', 'revoked membership'),
      (${TENANT}, ${ROLE_SUBJECTS}, ${BEN.subject}, 'active', 'manual', 'test', 'active membership')
  `
}

describe.skipIf(!available)("AGENTS.md resolution and store: real PostgreSQL", () => {
  afterAll(async () => {
    const admin = postgres(urlFor("postgres"), { max: 1 })
    try {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${SCRATCH_DB}" WITH (FORCE)`)
    } finally {
      await admin.end()
    }
  }, 60_000)

  test("precedence, revoked memberships, caller isolation, conflicts and pack defaults", async () => {
    const admin = postgres(urlFor("postgres"), { max: 1 })
    try {
      await admin.unsafe(`CREATE DATABASE "${SCRATCH_DB}"`)
    } finally {
      await admin.end()
    }
    const { initDbForScripts } = await import("#db")
    initDbForScripts(urlFor(SCRATCH_DB))
    const { runAutoMigrations } = await import("../auto-migrate")
    await runAutoMigrations()

    const sql = postgres(urlFor(SCRATCH_DB), { max: 1, onnotice: () => {} })
    try {
      await seed(sql)
      const templates = await import("./templates")
      const assignments = await import("./assignments")
      const caller = await import("./caller")
      const effective = await import("./effective")
      const pack = await import("../config-pack-agents-md")

      const resolveFor = async (subject: string, groups: string[], subjectSpace: "console" | "idp" = "idp") =>
        (await caller.resolveAgentsMdForCallerGroups({ tenantId: TENANT, subjectId: subject, subjectSpace, groups }))
          ?.name ?? null

      expect(await resolveFor(ADA.subject, [])).toBeNull()

      const fallback = (
        await templates.createAgentsMdTemplate(TENANT, "admin", {
          name: "Everyone",
          description: "",
          content: "# Everyone\n",
          isDefault: true,
        })
      ).after
      const eng = (
        await templates.createAgentsMdTemplate(TENANT, "admin", {
          name: "Engineering",
          description: "",
          content: "# Engineering\n",
          isDefault: false,
        })
      ).after
      const ops = (
        await templates.createAgentsMdTemplate(TENANT, "admin", {
          name: "Operations",
          description: "",
          content: "# Operations\n",
          isDefault: false,
        })
      ).after
      const named = (
        await templates.createAgentsMdTemplate(TENANT, "admin", {
          name: "Named",
          description: "",
          content: "# Named\n",
          isDefault: false,
        })
      ).after
      const personal = (
        await templates.createAgentsMdTemplate(TENANT, "admin", {
          name: "Ada only",
          description: "",
          content: "# Ada\n",
          isDefault: false,
        })
      ).after
      if (!fallback || !eng || !ops || !named || !personal) throw new Error("templates were not created")

      expect(fallback.contentSha256).toBe(new Bun.CryptoHasher("sha256").update("# Everyone\n").digest("hex"))
      expect(await resolveFor(ADA.subject, [])).toBe("Everyone")

      await assignments.replaceAgentsMdRoleAssignments(TENANT, [
        { roleId: ROLE_OPS, templateId: ops.id },
        { roleId: ROLE_ENG, templateId: eng.id },
        { roleId: ROLE_SUBJECTS, templateId: named.id },
      ])
      expect(await resolveFor(ADA.subject, ["grp-eng"])).toBe("Engineering")
      expect(await resolveFor(ADA.subject, ["grp-eng", "grp-ops"])).toBe("Operations")
      expect(await resolveFor(BEN.subject, [])).toBe("Named")
      expect(await resolveFor(CY.subject, [])).toBe("Everyone")

      await assignments.replaceAgentsMdRoleAssignments(TENANT, [
        { roleId: ROLE_ENG, templateId: eng.id },
        { roleId: ROLE_OPS, templateId: ops.id },
      ])
      expect(await resolveFor(ADA.subject, ["grp-eng", "grp-ops"])).toBe("Engineering")

      await assignments.setAgentsMdUserAssignment(TENANT, ADA.id, personal.id)
      expect(await resolveFor(ADA.subject, ["grp-eng", "grp-ops"])).toBe("Ada only")
      expect(await resolveFor(BEN.subject, ["grp-eng"])).toBe("Engineering")
      expect(await resolveFor(ADA.id, [], "console")).toBe("Ada only")
      expect(await resolveFor(ADA.id, [], "idp")).toBe("Everyone")

      const view = await effective.resolveAgentsMdEffectiveForUser(TENANT, BEN.id, ["grp-ops"])
      expect(view.effective).toMatchObject({ name: "Operations", source: "role", roleId: ROLE_OPS })
      expect(view.effective).not.toHaveProperty("content")

      await assignments.removeAgentsMdUserAssignment(TENANT, ADA.id)
      expect(await resolveFor(ADA.subject, [])).toBe("Everyone")
      await templates.setAgentsMdDefault(TENANT, "admin", null)
      expect(await resolveFor(ADA.subject, [])).toBeNull()

      const status = async (run: () => Promise<unknown>) => {
        try {
          await run()
          return 200
        } catch (error) {
          return (error as { status?: number }).status ?? 500
        }
      }
      expect(
        await status(() =>
          templates.createAgentsMdTemplate(TENANT, "admin", {
            name: "Engineering",
            description: "",
            content: "# dup\n",
            isDefault: false,
          }),
        ),
      ).toBe(409)
      expect(
        await status(() => templates.updateAgentsMdTemplate(TENANT, "admin", ops.id, { name: "Engineering" })),
      ).toBe(409)
      expect(
        await status(() => templates.updateAgentsMdTemplate(OTHER_TENANT, "admin", ops.id, { content: "# x" })),
      ).toBe(404)
      expect(await status(() => templates.deleteAgentsMdTemplate(OTHER_TENANT, ops.id))).toBe(404)
      expect(await status(() => assignments.setAgentsMdUserAssignment(OTHER_TENANT, ADA.id, ops.id))).toBe(404)
      expect(await status(() => assignments.setAgentsMdUserAssignment(TENANT, ADA.id, randomUUID()))).toBe(404)
      expect(
        await status(() =>
          assignments.replaceAgentsMdRoleAssignments(TENANT, [{ roleId: FOREIGN_ROLE, templateId: ops.id }]),
        ),
      ).toBe(404)
      expect(await status(() => effective.resolveAgentsMdEffectiveForUser(OTHER_TENANT, ADA.id, []))).toBe(404)

      const updated = await templates.updateAgentsMdTemplate(TENANT, "admin", eng.id, { content: "# Engineering v2\n" })
      expect(updated.after?.contentSha256).not.toBe(eng.contentSha256)

      const exported = await pack.exportPackAgentsMdTemplates(TENANT)
      expect(exported.map((entry) => entry.name)).toEqual([
        "Ada only",
        "Engineering",
        "Everyone",
        "Named",
        "Operations",
      ])
      await templates.setAgentsMdDefault(TENANT, "admin", fallback.id)
      const reExported = (await pack.exportPackAgentsMdTemplates(TENANT)).map((entry) =>
        entry.name === "Operations" ? { ...entry, isDefault: true } : entry,
      )

      const intoEmpty = await pack.applyPackAgentsMdTemplates(OTHER_TENANT, reExported, "skip")
      expect(intoEmpty).toMatchObject({ created: 5, updated: 0, skipped: 0, errors: [] })
      const otherDefaults = await sql`
        SELECT name FROM agents_md_template WHERE tenant_id = ${OTHER_TENANT} AND is_default ORDER BY name
      `
      expect(otherDefaults.map((row) => row.name)).toEqual(["Everyone"])

      const intoConfigured = await pack.applyPackAgentsMdTemplates(
        TENANT,
        [{ name: "Operations", description: "", content: "# Ops v2\n", isDefault: true }],
        "overwrite",
      )
      expect(intoConfigured.updated).toBe(1)
      expect(intoConfigured.notes?.length).toBe(1)
      const tenantDefaults = await sql`SELECT name FROM agents_md_template WHERE tenant_id = ${TENANT} AND is_default`
      expect(tenantDefaults.map((row) => row.name)).toEqual(["Everyone"])

      const deleted = await templates.deleteAgentsMdTemplate(TENANT, eng.id)
      expect(deleted.before?.id).toBe(eng.id)
      const roleRows = await assignments.listAgentsMdRoleAssignments(TENANT)
      expect(roleRows.map((row) => row.roleId)).toEqual([ROLE_OPS])
    } finally {
      await sql.end()
    }
  }, 600_000)
})
