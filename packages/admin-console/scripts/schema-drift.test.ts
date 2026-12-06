import { afterAll, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "@vindcom/platform-core/testing/scratch-dir"
import { sql } from "drizzle-orm"
import {
  boolean,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core"
import {
  SQL_MANAGED_TABLES,
  SQL_MANAGED_TABLES_BY_CHAIN,
  describeDeclaredSchema,
  loadDeclaredSchemaModules,
  sqlManagedTablesFor,
  diffSchemaShapes,
  isNullDefaultExpression,
  normaliseSqlType,
  type SchemaShape,
  type TableShape,
} from "./schema-drift"

function table(overrides: Partial<TableShape> = {}): TableShape {
  return {
    columns: { id: { type: "uuid", notNull: true, hasDefault: true } },
    primaryKey: ["id"],
    foreignKeys: [],
    uniques: [],
    indexes: {},
    ...overrides,
  }
}

function shape(tables: Record<string, TableShape>, enums: Record<string, string[]> = {}): SchemaShape {
  return { tables, enums }
}

describe("normaliseSqlType", () => {
  it("maps Drizzle spellings onto the names format_type reports", () => {
    expect(normaliseSqlType("varchar(255)")).toBe("character varying(255)")
    expect(normaliseSqlType("varchar")).toBe("character varying")
    expect(normaliseSqlType("timestamp")).toBe("timestamp without time zone")
    expect(normaliseSqlType("timestamp (3) with time zone")).toBe("timestamp(3) with time zone")
    expect(normaliseSqlType("timestamp (3)")).toBe("timestamp(3) without time zone")
    expect(normaliseSqlType("numeric(12, 4)")).toBe("numeric(12,4)")
    expect(normaliseSqlType("serial")).toBe("integer")
    expect(normaliseSqlType("bigserial")).toBe("bigint")
    expect(normaliseSqlType("char(2)")).toBe("character(2)")
    expect(normaliseSqlType("varchar(64)[]")).toBe("character varying(64)[]")
    expect(normaliseSqlType('"public"."sandbox_mode"')).toBe("sandbox_mode")
  })

  it("leaves names format_type already reports unchanged", () => {
    for (const type of [
      "uuid",
      "text",
      "jsonb",
      "integer",
      "bigint",
      "boolean",
      "text[]",
      "double precision",
      "real",
    ]) {
      expect(normaliseSqlType(type)).toBe(type)
    }
  })
})

describe("isNullDefaultExpression", () => {
  it("recognises the NULL defaults Postgres stores for DEFAULT NULL", () => {
    expect(isNullDefaultExpression("NULL::character varying")).toBe(true)
    expect(isNullDefaultExpression("NULL::jsonb")).toBe(true)
    expect(isNullDefaultExpression("null")).toBe(true)
  })

  it("keeps real defaults", () => {
    expect(isNullDefaultExpression("'legacy'::character varying")).toBe(false)
    expect(isNullDefaultExpression("now()")).toBe(false)
    expect(isNullDefaultExpression("'null'::jsonb")).toBe(false)
    expect(isNullDefaultExpression("nullif(a, b)")).toBe(false)
  })
})

describe("diffSchemaShapes", () => {
  it("reports nothing when the declared and migrated shapes agree", () => {
    const both = shape({ tenant: table() }, { tier: ["a", "b"] })
    expect(diffSchemaShapes(both, structuredClone(both), [])).toEqual([])
  })

  it("reports a declared table the migrations never create", () => {
    expect(diffSchemaShapes(shape({ tenant: table() }), shape({}), [])).toEqual([
      "table tenant: declared in Drizzle but missing from the migrated database",
    ])
  })

  it("reports a migrated table that is neither declared nor listed as SQL-managed", () => {
    expect(diffSchemaShapes(shape({}), shape({ orphan: table() }), [])).toEqual([
      "table orphan: present in the migrated database but not declared in Drizzle or listed as SQL-managed",
    ])
  })

  it("accepts a listed SQL-managed table and rejects a stale listing", () => {
    expect(diffSchemaShapes(shape({}), shape({ orphan: table() }), ["orphan"])).toEqual([])
    expect(diffSchemaShapes(shape({}), shape({}), ["gone"])).toEqual([
      "table gone: listed as SQL-managed but missing from the migrated database",
    ])
    expect(diffSchemaShapes(shape({ both: table() }), shape({ both: table() }), ["both"])).toEqual([
      "table both: listed as SQL-managed but also declared in Drizzle",
    ])
  })

  it("reports column presence, type, nullability and default drift", () => {
    const declared = shape({
      t: table({
        columns: {
          id: { type: "uuid", notNull: true, hasDefault: true },
          a: { type: "integer", notNull: true, hasDefault: false },
          b: { type: "text", notNull: false, hasDefault: true },
          only_declared: { type: "text", notNull: false, hasDefault: false },
        },
      }),
    })
    const actual = shape({
      t: table({
        columns: {
          id: { type: "uuid", notNull: true, hasDefault: true },
          a: { type: "double precision", notNull: false, hasDefault: false },
          b: { type: "text", notNull: false, hasDefault: false },
          only_migrated: { type: "text", notNull: false, hasDefault: false },
        },
      }),
    })
    expect(diffSchemaShapes(declared, actual, [])).toEqual([
      "column t.a: type is integer in Drizzle but double precision in the migrated database",
      "column t.a: NOT NULL in Drizzle but nullable in the migrated database",
      "column t.b: has a SQL default in Drizzle but none in the migrated database",
      "column t.only_declared: declared in Drizzle but missing from the migrated database",
      "column t.only_migrated: present in the migrated database but not declared in Drizzle",
    ])
  })

  it("reports primary key and foreign key drift regardless of constraint names", () => {
    const declared = shape({
      t: table({ primaryKey: ["id"], foreignKeys: ["(tenant_id) -> tenant(id) on delete cascade"] }),
    })
    const actual = shape({
      t: table({
        primaryKey: ["id", "tenant_id"],
        foreignKeys: ["(tenant_id) -> tenant(id) on delete no action", "(user_id) -> user(id) on delete set null"],
      }),
    })
    expect(diffSchemaShapes(declared, actual, [])).toEqual([
      "table t: primary key is (id) in Drizzle but (id, tenant_id) in the migrated database",
      "foreign key t (tenant_id) -> tenant(id) on delete cascade: declared in Drizzle but missing from the migrated database",
      "foreign key t (tenant_id) -> tenant(id) on delete no action: present in the migrated database but not declared in Drizzle",
      "foreign key t (user_id) -> user(id) on delete set null: present in the migrated database but not declared in Drizzle",
    ])
  })

  it("requires every declared unique key and allows extra SQL-only unique keys", () => {
    const declared = shape({ t: table({ uniques: ["(tenant_id, name)", "(slug) nulls not distinct"] }) })
    const actual = shape({ t: table({ uniques: ["(tenant_id, name)", "(slug)", "(extra)"] }) })
    expect(diffSchemaShapes(declared, actual, [])).toEqual([
      "unique key t (slug) nulls not distinct: declared in Drizzle but missing from the migrated database",
    ])
  })

  it("requires every declared index by name with the same definition and allows SQL-only indexes", () => {
    const declared = shape({
      t: table({
        indexes: {
          t_a_idx: { unique: false, partial: false, columns: ["a"] },
          t_b_idx: { unique: true, partial: true, columns: ["b"] },
          t_missing_idx: { unique: false, partial: false, columns: ["c"] },
        },
      }),
    })
    const actual = shape({
      t: table({
        indexes: {
          t_a_idx: { unique: false, partial: false, columns: ["a", "z"] },
          t_b_idx: { unique: false, partial: false, columns: ["b"] },
          t_sql_only_idx: { unique: false, partial: false, columns: ["d"] },
        },
      }),
    })
    expect(diffSchemaShapes(declared, actual, [])).toEqual([
      "index t.t_a_idx: is unique=false partial=false on (a) in Drizzle but unique=false partial=false on (a, z) in the migrated database",
      "index t.t_b_idx: is unique=true partial=true on (b) in Drizzle but unique=false partial=false on (b) in the migrated database",
      "index t.t_missing_idx: declared in Drizzle but missing from the migrated database",
    ])
  })

  it("reports enum drift", () => {
    expect(diffSchemaShapes(shape({}, { tier: ["a", "b"], gone: ["x"] }), shape({}, { tier: ["a", "c"] }), [])).toEqual(
      [
        "enum gone: declared in Drizzle but missing from the migrated database",
        "enum tier: values are (a, b) in Drizzle but (a, c) in the migrated database",
      ],
    )
  })
})

describe("describeDeclaredSchema", () => {
  const tier = pgEnum("drift_probe_tier", ["free", "paid"])
  const parent = pgTable("drift_parent", {
    id: uuid("id").primaryKey().defaultRandom(),
  })
  const child = pgTable(
    "drift_child",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      parentId: uuid("parent_id")
        .notNull()
        .references(() => parent.id, { onDelete: "cascade" }),
      ownerId: uuid("owner_id"),
      name: varchar("name", { length: 64 }).notNull(),
      count: integer("count").notNull().default(0),
      active: boolean("active").default(true),
      note: text("note").$defaultFn(() => "client side"),
      tier: tier("tier").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      slug: text("slug").unique(),
    },
    (t) => [
      foreignKey({ columns: [t.ownerId], foreignColumns: [parent.id] }).onDelete("set null"),
      unique("drift_child_parent_name_uniq").on(t.parentId, t.name).nullsNotDistinct(),
      index("drift_child_parent_idx").on(t.parentId, t.createdAt),
      uniqueIndex("drift_child_active_name_idx")
        .on(t.name)
        .where(sql`${t.active}`),
      index("drift_child_lower_name_idx").on(sql`lower(${t.name})`),
    ],
  )

  it("describes columns, keys, indexes and enums the way the database reports them", () => {
    const described = describeDeclaredSchema([{ tier, parent, child, unrelated: "value" }])
    expect(Object.keys(described.tables).sort()).toEqual(["drift_child", "drift_parent"])
    expect(described.enums).toEqual({ drift_probe_tier: ["free", "paid"] })
    const shapeOfChild = described.tables.drift_child!
    expect(shapeOfChild.columns).toEqual({
      id: { type: "uuid", notNull: true, hasDefault: true },
      parent_id: { type: "uuid", notNull: true, hasDefault: false },
      owner_id: { type: "uuid", notNull: false, hasDefault: false },
      name: { type: "character varying(64)", notNull: true, hasDefault: false },
      count: { type: "integer", notNull: true, hasDefault: true },
      active: { type: "boolean", notNull: false, hasDefault: true },
      note: { type: "text", notNull: false, hasDefault: false },
      tier: { type: "drift_probe_tier", notNull: true, hasDefault: false },
      created_at: { type: "timestamp with time zone", notNull: true, hasDefault: true },
      slug: { type: "text", notNull: false, hasDefault: false },
    })
    expect(shapeOfChild.primaryKey).toEqual(["id"])
    expect(shapeOfChild.foreignKeys).toEqual([
      "(owner_id) -> drift_parent(id) on delete set null",
      "(parent_id) -> drift_parent(id) on delete cascade",
    ])
    expect(shapeOfChild.uniques).toEqual(["(parent_id, name) nulls not distinct", "(slug)"])
    expect(shapeOfChild.indexes).toEqual({
      drift_child_parent_idx: { unique: false, partial: false, columns: ["parent_id", "created_at"] },
      drift_child_active_name_idx: { unique: true, partial: true, columns: ["name"] },
      drift_child_lower_name_idx: { unique: false, partial: false, columns: ["<expression>"] },
    })
  })

  it("treats a NULL default as no default, matching how Postgres stores DEFAULT NULL", () => {
    const nullable = pgTable("drift_nullable", {
      id: uuid("id").primaryKey(),
      pricing: text("pricing").default(sql`NULL`),
      upn: varchar("upn", { length: 255 }),
    })
    const columns = describeDeclaredSchema([{ nullable }]).tables.drift_nullable!.columns
    expect(columns.pricing!.hasDefault).toBe(false)
    expect(columns.upn!.hasDefault).toBe(false)
  })

  it("rejects two declarations of the same table", () => {
    expect(() => describeDeclaredSchema([{ parent }, { again: pgTable("drift_parent", { id: uuid("id") }) }])).toThrow(
      "drift_parent is declared more than once",
    )
  })
})

describe("SQL_MANAGED_TABLES", () => {
  it("lists the migration ledgers the runner and migration tests own", () => {
    expect(SQL_MANAGED_TABLES).toContain("__migrations")
    expect(SQL_MANAGED_TABLES).toContain("__migration_marker")
  })

  it("is sorted and free of duplicates so review diffs stay readable", () => {
    expect([...SQL_MANAGED_TABLES]).toEqual([...new Set(SQL_MANAGED_TABLES)].sort())
  })
})

describe("SQL_MANAGED_TABLES_BY_CHAIN", () => {
  it("keeps the Community list as the default SQL_MANAGED_TABLES", () => {
    expect(SQL_MANAGED_TABLES).toEqual(SQL_MANAGED_TABLES_BY_CHAIN.community)
    expect(sqlManagedTablesFor(["community"])).toEqual([...SQL_MANAGED_TABLES])
  })

  it("keeps each chain's list sorted, duplicate free and disjoint from the other chain", () => {
    for (const tables of Object.values(SQL_MANAGED_TABLES_BY_CHAIN)) {
      expect([...tables]).toEqual([...new Set(tables)].sort())
    }
    const community = new Set(SQL_MANAGED_TABLES_BY_CHAIN.community)
    expect(SQL_MANAGED_TABLES_BY_CHAIN.enterprise.filter((table) => community.has(table))).toEqual([])
  })

  it("unions the chains it is asked for into one sorted list", () => {
    const all = sqlManagedTablesFor(["enterprise", "community"])
    expect(all).toEqual(
      [...new Set([...SQL_MANAGED_TABLES_BY_CHAIN.community, ...SQL_MANAGED_TABLES_BY_CHAIN.enterprise])].sort(),
    )
  })
})

const schemaScratch = createScratchDirSync("schema-dirs-")

afterAll(() => {
  removeScratchDirSync(schemaScratch)
})

function schemaDir(label: string, markers: readonly string[]): string {
  const dir = join(schemaScratch.path, label)
  mkdirSync(dir, { recursive: true })
  for (const marker of markers)
    writeFileSync(
      join(dir, `${marker}.sql.ts`),
      `export const marker = "${marker}"
`,
    )
  writeFileSync(
    join(dir, "index.ts"),
    `export const marker = "${label}-index"
`,
  )
  return dir
}

describe("loadDeclaredSchemaModules", () => {
  it("loads the .sql.ts modules of every schema directory it is given, in order", async () => {
    const first = schemaDir("first", ["b-first", "a-first"])
    const second = schemaDir("second", ["a-second"])
    const modules = await loadDeclaredSchemaModules([first, second])
    expect(modules.map((module) => module.marker)).toEqual(["a-first", "b-first", "a-second"])
  })

  it("defaults to the Community schema directory", async () => {
    const tables = describeDeclaredSchema(await loadDeclaredSchemaModules()).tables
    expect(Object.keys(tables)).toContain("tenant")
  })
})
