import { join } from "node:path"
import { hydratePackageDotenvFromDisk } from "./hydrate-package-dotenv.mjs"

hydratePackageDotenvFromDisk(join(import.meta.dir, ".."))

import postgres from "postgres"
import { drizzle } from "drizzle-orm/postgres-js"
import { eq, or, sql } from "drizzle-orm"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import {
  tenantTable,
  userTable,
  roleTable,
  roleSubjectAssignmentTable,
  policyTable,
  llmConfigTable,
  agentPersonaTable,
} from "../src/schema"
import { EnterpriseAgents } from "@vindcom/platform-core/agents/enterprise-agents"
import { BUILT_IN_ROLES, GLOBAL_ADMINISTRATOR } from "../src/lib/built-in-roles"

const SEED_SLUG = "vindcom-dev"

function writeLine(line: string): void {
  process.stdout.write(`${line}
`)
}

function writeError(line: string): void {
  process.stderr.write(`${line}
`)
}

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  writeError("ERROR: DATABASE_URL is required. Set it in .env or environment.")
  process.exit(1)
}

const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY
if (!ENCRYPTION_KEY) {
  writeError(
    "ERROR: ENCRYPTION_KEY is required to seed encrypted signing secrets. " + "Generate one with: openssl rand -hex 32",
  )
  process.exit(1)
}

async function generateEncryptedSecret(): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const plaintext = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
  return Encryption.encrypt(plaintext, ENCRYPTION_KEY!)
}

const SSO_TENANT_ID = process.env.SSO_TENANT_ID
if (!SSO_TENANT_ID) {
  writeError("ERROR: SSO_TENANT_ID is required. Set it in .env or environment.")
  process.exit(1)
}

const SEED_USER_OID = process.env.SEED_USER_OID
const SEED_USER_EMAIL = process.env.SEED_USER_EMAIL ?? "admin@ellmgate.local"
const SEED_USER_DISPLAY_NAME = process.env.SEED_USER_DISPLAY_NAME ?? "Ellmgate Admin"
const FORCE = process.argv.includes("--force")
const WITH_SAMPLE_MODELS = process.argv.includes("--with-sample-models")

if (!SEED_USER_OID) {
  writeError(
    [
      "ERROR: SEED_USER_OID is required.",
      "",
      "To find your Entra Object ID:",
      "  1. Go to Azure Portal > Microsoft Entra ID > Users",
      "  2. Click your user > copy the 'Object ID' field",
      "  3. Set SEED_USER_OID=<that-uuid> in your .env or environment",
      "",
      "Or decode any Entra JWT token and look for the 'oid' claim.",
    ].join("\n"),
  )
  process.exit(1)
}

const client = postgres(DATABASE_URL, { max: 1 })
const db = drizzle(client, {
  schema: {
    tenantTable,
    userTable,
    roleTable,
    policyTable,
    llmConfigTable,
    agentPersonaTable,
  },
})

async function findConflicts() {
  return db
    .select()
    .from(tenantTable)
    .where(
      or(
        eq(tenantTable.id, SSO_TENANT_ID!),
        eq(tenantTable.slug, SEED_SLUG),
        eq(tenantTable.entraDirectoryId, SSO_TENANT_ID!),
      ),
    )
}

async function seed() {
  writeLine("=== Ellmgate Admin Console - Database Seed ===\n")

  const conflicts = await findConflicts()
  const exactMatch = conflicts.find((t) => t.id === SSO_TENANT_ID)
  const staleConflicts = conflicts.filter((t) => t.id !== SSO_TENANT_ID)

  if (exactMatch && staleConflicts.length === 0 && !FORCE) {
    writeLine(`Tenant already exists: ${exactMatch.name} (${exactMatch.id})`)
    writeLine("All seed data is up to date.")
    writeLine("Use --force to drop and recreate all seed data.")
    await client.end()
    return
  }

  if (staleConflicts.length > 0 && !FORCE) {
    writeError("ERROR: Found stale tenant(s) conflicting with current SSO_TENANT_ID:\n")
    for (const stale of staleConflicts) {
      writeError(`  ID:   ${stale.id}`)
      writeError(`  Slug: ${stale.slug}`)
      writeError(`  Entra Directory: ${stale.entraDirectoryId}\n`)
    }
    writeError(`Current SSO_TENANT_ID: ${SSO_TENANT_ID}`)
    writeError("\nRun with --force to remove stale data and re-seed.")
    await client.end()
    process.exit(1)
  }

  if (FORCE && conflicts.length > 0) {
    writeLine(`--force: Deleting ${conflicts.length} conflicting tenant(s) (cascades to all related data)...`)
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('audit_trail.allow_delete', 'on', true)`)
      for (const conflict of conflicts) {
        writeLine(`  Removing: ${conflict.name} (${conflict.id})`)
        await tx.delete(tenantTable).where(eq(tenantTable.id, conflict.id))
      }
    })
  }

  writeLine("1. Creating tenant...")
  const auditSigningKeyEnc = await generateEncryptedSecret()
  const [tenant] = await db
    .insert(tenantTable)
    .values({
      id: SSO_TENANT_ID!,
      name: "Ellmgate Development",
      slug: SEED_SLUG,
      entraDirectoryId: SSO_TENANT_ID!,
      idpDirectoryId: SSO_TENANT_ID!,
      enabled: true,
      auditSigningKeyEnc,
    })
    .returning()
  writeLine(`   Tenant: ${tenant!.name} (${tenant!.id})`)

  writeLine("2. Creating admin user...")
  const [user] = await db
    .insert(userTable)
    .values({
      tenantId: tenant!.id,
      entraObjectId: SEED_USER_OID!,
      idpUserId: SEED_USER_OID!,
      email: SEED_USER_EMAIL,
      displayName: SEED_USER_DISPLAY_NAME,
      enabled: true,
    })
    .returning()
  writeLine(`   User: ${user!.displayName} <${user!.email}> (oid: ${user!.entraObjectId})`)

  writeLine("3. Creating roles...")
  const roleData = BUILT_IN_ROLES.map((role) => ({
    tenantId: tenant!.id,
    name: role.name,
    applicability: role.applicability,
    entraGroupIds: [] as string[],
    permissions: { ...role.permissions },
    isSystem: true,
  }))
  const roles = await db.insert(roleTable).values(roleData).returning()
  for (const role of roles) {
    writeLine(`   Role: ${role.name} (system: ${role.isSystem})`)
  }

  const adminRole = roles.find((role) => role.name === GLOBAL_ADMINISTRATOR)
  if (!adminRole) {
    throw new Error("seeded Global Administrator role missing — cannot bind SEED_USER_OID to it")
  }
  await db.insert(roleSubjectAssignmentTable).values({
    tenantId: tenant!.id,
    roleId: adminRole.id,
    subjectId: SEED_USER_OID!,
    status: "active",
    source: "seed_script",
    assignedBy: "seed_script",
    reason: "first administrator assigned during database seeding",
  })
  await db.update(roleTable).set({ applicability: "explicit_subjects" }).where(eq(roleTable.id, adminRole.id))
  writeLine(`   Bound Global Administrator role to SEED_USER_OID (${SEED_USER_OID})`)

  writeLine("4. Creating policies...")
  const policyData = [
    {
      tenantId: tenant!.id,
      name: "Block destructive commands",
      type: "tool_permission",
      rules: [
        { permission: "bash", pattern: "rm -rf *", action: "deny" },
        { permission: "bash", pattern: "git push --force*", action: "deny" },
      ],
      priority: 100,
      enabled: true,
    },
    {
      tenantId: tenant!.id,
      name: "Protect environment files",
      type: "tool_permission",
      rules: [
        { permission: "edit", pattern: "*.env", action: "deny" },
        { permission: "edit", pattern: "*.env.*", action: "deny" },
        { permission: "read", pattern: "*.env", action: "ask" },
      ],
      priority: 90,
      enabled: true,
    },
    {
      tenantId: tenant!.id,
      name: "Allow all standard tools",
      type: "tool_permission",
      rules: [{ permission: "*", pattern: "*", action: "allow" }],
      priority: 0,
      enabled: true,
    },
  ]
  const policies = await db.insert(policyTable).values(policyData).returning()
  for (const policy of policies) {
    writeLine(`   Policy: ${policy.name} (priority: ${policy.priority}, enabled: ${policy.enabled})`)
  }

  writeLine("5. Creating agent personas...")
  const orchestrator = EnterpriseAgents.getOrchestratorAgent()
  const personaData = [
    {
      tenantId: tenant!.id,
      name: orchestrator.name,
      description: orchestrator.description,
      mode: orchestrator.mode,
      prompt: orchestrator.prompt,
      color: orchestrator.color ?? "#4A90D9",
      hidden: false,
      permission: orchestrator.permission,
      enabled: true,
    },
    {
      tenantId: tenant!.id,
      name: "security-review",
      description: "Security analysis of code changes. Read-only, identifies OWASP Top 10 vulnerabilities.",
      mode: "subagent",
      prompt:
        "You are the security review agent. Analyze code for security vulnerabilities including OWASP Top 10, injection attacks, authentication issues, and data exposure. You are read-only and cannot modify files.",
      color: "#E74C3C",
      hidden: false,
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        bash: "deny",
        edit: "deny",
        write: "deny",
      } as Record<string, string | Record<string, string>>,
      enabled: true,
    },
    {
      tenantId: tenant!.id,
      name: "code-review",
      description: "Code quality review. Read-only, identifies bugs, patterns, and improvement opportunities.",
      mode: "subagent",
      prompt:
        "You are the code review agent. Analyze code for quality issues, bugs, anti-patterns, and improvement opportunities. You are read-only and cannot modify files.",
      color: "#3498DB",
      hidden: false,
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        bash: "deny",
        edit: "deny",
        write: "deny",
      } as Record<string, string | Record<string, string>>,
      enabled: true,
    },
    {
      tenantId: tenant!.id,
      name: "documentation",
      description: "Documentation updates. Can only write to *.md files.",
      mode: "subagent",
      prompt:
        "You are the documentation agent. Write and update documentation files. You can only modify Markdown (.md) files.",
      color: "#2ECC71",
      hidden: false,
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        edit: { "*.md": "allow", "*": "deny" },
        write: { "*.md": "allow", "*": "deny" },
      } as Record<string, string | Record<string, string>>,
      enabled: true,
    },
    {
      tenantId: tenant!.id,
      name: "test-writer",
      description: "Test generation. Can only write to *.test.* and *.spec.* files.",
      mode: "subagent",
      prompt:
        "You are the test writer agent. Generate comprehensive tests for the codebase. You can only modify test files (*.test.* and *.spec.*).",
      color: "#9B59B6",
      hidden: false,
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        edit: { "*.test.*": "allow", "*.spec.*": "allow", "*": "deny" },
        write: { "*.test.*": "allow", "*.spec.*": "allow", "*": "deny" },
      } as Record<string, string | Record<string, string>>,
      enabled: true,
    },
  ]
  const personas = await db.insert(agentPersonaTable).values(personaData).returning()
  for (const persona of personas) {
    writeLine(`   Persona: ${persona.name} (mode: ${persona.mode}, enabled: ${persona.enabled})`)
  }

  const { seedDefaultEvalSuitesIfInstalled } = await import("../src/lib/server/evaluations-lifecycle")
  const evalSuiteSeed = await seedDefaultEvalSuitesIfInstalled(tenant!.id)
  writeLine(`6. Default eval suites: ${evalSuiteSeed}`)
  if (evalSuiteSeed === "unavailable") {
    writeError(
      "   The Enterprise evaluations module is installed but failed to load; check the console logs, fix the install and re-run the seed or provision the tenant again to create the default eval suites.",
    )
  }

  let modelCount = 0
  if (WITH_SAMPLE_MODELS) {
    writeLine("7. Creating sample model configs (--with-sample-models)...")
    const modelData = [
      {
        tenantId: tenant!.id,
        providerId: "anthropic",
        modelId: "claude-sonnet-4-5-20250929",
        enabled: true,
        allowedRoleIds: [] as string[],
      },
      {
        tenantId: tenant!.id,
        providerId: "anthropic",
        modelId: "claude-opus-4-6",
        enabled: true,
        allowedRoleIds: [] as string[],
      },
      {
        tenantId: tenant!.id,
        providerId: "anthropic",
        modelId: "claude-haiku-4-5-20251001",
        enabled: true,
        allowedRoleIds: [] as string[],
      },
      {
        tenantId: tenant!.id,
        providerId: "openai",
        modelId: "gpt-4o",
        enabled: true,
        allowedRoleIds: [] as string[],
      },
    ]
    const models = await db.insert(llmConfigTable).values(modelData).returning()
    modelCount = models.length
    for (const model of models) {
      writeLine(`   Model: ${model.providerId}/${model.modelId} (enabled: ${model.enabled})`)
    }
  } else {
    writeLine("7. Skipping model configs (add via Admin Console or use --with-sample-models)")
  }

  writeLine("\n=== Seed complete! ===")
  writeLine(`\nTenant ID:  ${tenant!.id}`)
  writeLine(`User OID:   ${SEED_USER_OID}`)
  writeLine(`User Email: ${SEED_USER_EMAIL}`)
  writeLine(`Roles:      ${roles.map((r) => r.name).join(", ")}`)
  writeLine(`Policies:   ${policies.length}`)
  writeLine(`Personas:   ${personas.length}`)
  writeLine(`Eval suites: ${evalSuiteSeed}`)
  writeLine(`Models:     ${modelCount}`)
  if (!WITH_SAMPLE_MODELS) {
    writeLine(`\nIMPORTANT: No LLM models were created. Add models with API keys via the Admin Console.`)
    writeLine(`In enterprise mode, agents can ONLY use models configured in the Admin Console.`)
  }
  writeLine(`\nYou can now start the dev server with: bun run dev`)

  await client.end()
}

seed()
  .then(() => process.exit(0))
  .catch((err) => {
    writeError(`Seed failed: ${err instanceof Error ? err.message : String(err)}`)
    client.end().then(() => process.exit(1))
  })
