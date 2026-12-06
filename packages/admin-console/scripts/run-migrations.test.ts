import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import {
  assertChainsDisjoint,
  formatPgvectorUnavailableError,
  isAlreadyExistsError,
  loadChainFiles,
  planMigrationChains,
  type MigrationChain,
  isPgvectorUnavailableError,
  migrationRequiresPgvector,
  parseMigrationStatements,
  unsupportedPostgresMessage,
} from "./run-migrations"

const COMMUNITY_MIGRATIONS_DIR = join(import.meta.dir, "..", "migrations")
const RETIRED_V05_DROP_MIGRATION = "0133_drop_v05_hivemind_ci"

describe("retired HiveMind v0.5 schema", () => {
  const shipped = readdirSync(COMMUNITY_MIGRATIONS_DIR).filter((file) => file.endsWith(".sql"))

  it("ships no migration that creates the retired hive_mind or ci tables", () => {
    const creators = shipped.filter((file) =>
      /create\s+table\s+(if\s+not\s+exists\s+)?"?(hive_mind_|ci_[a-z])/i.test(
        readFileSync(join(COMMUNITY_MIGRATIONS_DIR, file), "utf8"),
      ),
    )
    expect(creators).toEqual([])
  })

  it("keeps the drop migration for installs that never ran it", () => {
    expect(shipped).toContain(`${RETIRED_V05_DROP_MIGRATION}.sql`)
  })
})

describe("unsupportedPostgresMessage", () => {
  it("rejects PostgreSQL 14 with a clear minimum-version message", () => {
    expect(unsupportedPostgresMessage(140011, "14.11 (Debian 14.11-1)")).toBe(
      "Ellmgate requires PostgreSQL 15 or later (found 14.11 (Debian 14.11-1)). Upgrade the database server before starting the admin console.",
    )
  })

  it("accepts PostgreSQL 15 and later", () => {
    expect(unsupportedPostgresMessage(150000, "15.0")).toBeNull()
    expect(unsupportedPostgresMessage(170002, "17.2")).toBeNull()
  })

  it("rejects an unreadable version number", () => {
    expect(unsupportedPostgresMessage(Number.NaN, "")).toContain("found NaN")
  })
})

describe("parseMigrationStatements", () => {
  it("splits SQL on statement-breakpoint markers", () => {
    const sql = `CREATE TABLE a (id int);
--> statement-breakpoint
CREATE TABLE b (id int);`
    expect(parseMigrationStatements(sql)).toEqual(["CREATE TABLE a (id int);", "CREATE TABLE b (id int);"])
  })

  it("trims segments and drops empty ones", () => {
    const sql = `
--> statement-breakpoint
ALTER TABLE t ADD COLUMN x int;
--> statement-breakpoint

--> statement-breakpoint
`
    expect(parseMigrationStatements(sql)).toEqual(["ALTER TABLE t ADD COLUMN x int;"])
  })
})

describe("isAlreadyExistsError", () => {
  it("detects duplicate-object codes on the error root", () => {
    expect(isAlreadyExistsError({ code: "42P07" })).toBe(true)
    expect(isAlreadyExistsError({ code: "42701" })).toBe(true)
    expect(isAlreadyExistsError({ code: "42710" })).toBe(true)
    expect(isAlreadyExistsError({ code: "23505" })).toBe(false)
  })

  it("walks nested cause chains", () => {
    expect(
      isAlreadyExistsError({
        message: "wrapper",
        cause: { message: "inner", cause: { code: "42701" } },
      }),
    ).toBe(true)
  })

  it("keeps the narrow set the whole-file HiveMind runner relies on", () => {
    for (const code of ["42P06", "42723", "42712", "42P04", "42P03", "42P05"]) {
      expect(isAlreadyExistsError({ code })).toBe(false)
    }
  })
})

describe("pgvector availability errors", () => {
  it("recognizes missing extension control file messages", () => {
    const err = new Error('could not open extension control file "/usr/share/postgresql/extension/vector.control"')
    expect(isPgvectorUnavailableError(err)).toBe(true)
  })

  it("formats an actionable hint", () => {
    const err = new Error('extension "vector" is not available')
    const message = formatPgvectorUnavailableError(err)
    expect(message).toContain("pgvector/pgvector:pg17")
    expect(message).not.toContain("MIGRATION.md")
    expect(message).toContain('extension "vector" is not available')
  })

  it("recognizes runtime failures from a missing vector type or index method", () => {
    expect(isPgvectorUnavailableError(new Error('type "vector" does not exist'))).toBe(true)
    expect(isPgvectorUnavailableError(new Error('access method "hnsw" does not exist'))).toBe(true)
    expect(isPgvectorUnavailableError(new Error('operator class "vector_cosine_ops" does not exist'))).toBe(true)
  })

  it("does not treat unrelated errors as pgvector failures", () => {
    expect(isPgvectorUnavailableError(new Error('relation "llm_config" does not exist'))).toBe(false)
    expect(isPgvectorUnavailableError(new Error("syntax error at or near"))).toBe(false)
  })
})

describe("migrationRequiresPgvector", () => {
  it("flags migrations that create the vector extension or vector columns", () => {
    expect(migrationRequiresPgvector("CREATE EXTENSION IF NOT EXISTS vector;")).toBe(true)
    expect(migrationRequiresPgvector('ALTER TABLE t ADD COLUMN "embedding" vector(1536);')).toBe(true)
    expect(migrationRequiresPgvector("CREATE FUNCTION f(p_query_embedding vector, p_limit int) ...")).toBe(true)
    expect(migrationRequiresPgvector("CREATE INDEX i ON t USING hnsw (embedding vector_cosine_ops);")).toBe(true)
  })

  it("flags the retired HiveMind v0.5 drop migration the Community chain still ships", () => {
    const dropRetired = readFileSync(join(COMMUNITY_MIGRATIONS_DIR, `${RETIRED_V05_DROP_MIGRATION}.sql`), "utf8")
    expect(migrationRequiresPgvector(dropRetired)).toBe(true)
    expect(migrationRequiresPgvector("DROP TABLE IF EXISTS hive_mind_chunk CASCADE;")).toBe(true)
    expect(migrationRequiresPgvector("DROP TABLE IF EXISTS ci_scene CASCADE;")).toBe(true)
    expect(migrationRequiresPgvector("DROP TABLE IF EXISTS collective_intel_metric CASCADE;")).toBe(true)
  })

  it("does not flag core migrations or built-in tsvector full-text search", () => {
    expect(migrationRequiresPgvector('ALTER TABLE "llm_config" ADD COLUMN "model_type" varchar(32);')).toBe(false)
    expect(
      migrationRequiresPgvector(
        `ALTER TABLE t ADD COLUMN "search_tsv" tsvector GENERATED ALWAYS AS (to_tsvector('english', body)) STORED;`,
      ),
    ).toBe(false)
    expect(migrationRequiresPgvector("CREATE INDEX i ON t USING gin (to_tsvector('english', \"summary\"));")).toBe(
      false,
    )
    expect(migrationRequiresPgvector("ALTER TABLE t ADD COLUMN \"extensions\" jsonb DEFAULT '[]'::jsonb;")).toBe(false)
  })
})

const chainScratch = createScratchDirSync("mig-chains-")

afterAll(() => {
  removeScratchDirSync(chainScratch)
})

function chainDir(label: string, files: readonly string[]): string {
  const dir = join(chainScratch.path, label)
  mkdirSync(dir, { recursive: true })
  for (const file of files) writeFileSync(join(dir, file), "SELECT 1;")
  return dir
}

function chain(name: MigrationChain["name"], dir: string): MigrationChain {
  return { name, dir }
}

describe("assertChainsDisjoint", () => {
  it("accepts chains whose file names never repeat", () => {
    expect(() =>
      assertChainsDisjoint([
        { name: "community", files: ["0001_a.sql", "0002_b.sql"] },
        { name: "enterprise", files: ["ee-0001_c.sql"] },
      ]),
    ).not.toThrow()
  })

  it("refuses a file name that appears in more than one chain and names both chains", () => {
    expect(() =>
      assertChainsDisjoint([
        { name: "community", files: ["0001_a.sql", "0037_evals.sql"] },
        { name: "enterprise", files: ["0037_evals.sql"] },
      ]),
    ).toThrow('Migration "0037_evals" is in more than one chain: community, enterprise')
  })
})

describe("loadChainFiles", () => {
  it("reads only .sql files, sorted, so a placeholder in an empty chain is ignored", async () => {
    const community = chainDir("load-community", ["0002_b.sql", "0001_a.sql", "README.md"])
    const enterprise = chainDir("load-enterprise", [".keep"])
    const loaded = await loadChainFiles([chain("community", community), chain("enterprise", enterprise)])
    expect(loaded.map((entry) => [entry.chain.name, entry.files])).toEqual([
      ["community", ["0001_a.sql", "0002_b.sql"]],
      ["enterprise", []],
    ])
  })

  it("fails clearly when a chain directory is missing", async () => {
    const missing = join(chainScratch.path, "missing-chain")
    await expect(loadChainFiles([chain("community", missing)])).rejects.toThrow(
      `Migration files are unavailable at ${missing}`,
    )
  })
})

describe("planMigrationChains", () => {
  it("applies the whole Community chain before the Enterprise chain whatever the names sort to", async () => {
    const community = chainDir("order-community", ["0001_a.sql", "0005_e.sql"])
    const enterprise = chainDir("order-enterprise", ["0003_relocated.sql", "ee-0001_new.sql"])
    const loaded = await loadChainFiles([chain("enterprise", enterprise), chain("community", community)])
    const pending = planMigrationChains(loaded, new Set())
    expect(pending.map((m) => `${m.chain}:${m.name}`)).toEqual([
      "community:0001_a",
      "community:0005_e",
      "enterprise:0003_relocated",
      "enterprise:ee-0001_new",
    ])
  })

  it("plans only untracked migrations, so a tracked migration never runs again", async () => {
    const community = chainDir("tracked-community", ["0001_a.sql", "0007_b.sql", "0009_x.sql"])
    const enterprise = chainDir("tracked-enterprise", ["0071_eval.sql", "ee-0001_new.sql"])
    const loaded = await loadChainFiles([chain("community", community), chain("enterprise", enterprise)])
    const pending = planMigrationChains(loaded, new Set(["0001_a", "0007_b", "0071_eval", "ee-0001_new"]))
    expect(pending.map((m) => `${m.chain}:${m.name}`)).toEqual(["community:0009_x"])
  })

  it("plans nothing once every shipped migration is tracked", async () => {
    const community = chainDir("all-tracked", ["0001_a.sql", "0002_b.sql"])
    const loaded = await loadChainFiles([chain("community", community)])
    expect(planMigrationChains(loaded, new Set(["0001_a", "0002_b"]))).toEqual([])
  })

  it("plans the Community chain alone when no Enterprise directory exists", async () => {
    const community = chainDir("community-only", ["0001_a.sql"])
    const pending = planMigrationChains(await loadChainFiles([chain("community", community)]), new Set())
    expect(pending.map((m) => m.chain)).toEqual(["community"])
    expect(pending[0]?.path).toBe(join(community, "0001_a.sql"))
  })

  it("ignores a tracked migration whose file no longer ships", async () => {
    const community = chainDir("orphan-community", ["0088_kept.sql", "0133_drop.sql"])
    const loaded = await loadChainFiles([chain("community", community)])
    const pending = planMigrationChains(
      loaded,
      new Set(["0088_kept", "0089_add-hive-mind", "0132_ci_gone", "0133_drop"]),
    )
    expect(pending).toEqual([])
  })

  it("refuses to plan when a file name collides across chains", async () => {
    const community = chainDir("collide-community", ["0037_evals.sql"])
    const enterprise = chainDir("collide-enterprise", ["0037_evals.sql"])
    const loaded = await loadChainFiles([chain("community", community), chain("enterprise", enterprise)])
    expect(() => planMigrationChains(loaded, new Set())).toThrow("is in more than one chain")
  })
})
