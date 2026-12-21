import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { is, SQL } from "drizzle-orm"
import { getTableConfig, isPgEnum, PgDialect, PgTable, type PgColumn } from "drizzle-orm/pg-core"
import type { MigrationChainName, Sql } from "./run-migrations"

export type ColumnShape = { type: string; notNull: boolean; hasDefault: boolean }
export type IndexShape = { unique: boolean; partial: boolean; columns: string[] }
export type TableShape = {
  columns: Record<string, ColumnShape>
  primaryKey: string[]
  foreignKeys: string[]
  uniques: string[]
  indexes: Record<string, IndexShape>
}
export type SchemaShape = { tables: Record<string, TableShape>; enums: Record<string, string[]> }

export const SQL_MANAGED_TABLES_BY_CHAIN: Readonly<Record<MigrationChainName, readonly string[]>> = {
  community: [
    "__migration_marker",
    "__migrations",
    "metric_rollup_checkpoint",
    "persona_retirement_note",
    "role_permission_migration_note",
    "siem_export_ack",
    "siem_export_state",
  ],
  enterprise: [],
}

export const SQL_MANAGED_TABLES: readonly string[] = SQL_MANAGED_TABLES_BY_CHAIN.community

export function sqlManagedTablesFor(chains: readonly MigrationChainName[]): string[] {
  return [...new Set(chains.flatMap((chain) => SQL_MANAGED_TABLES_BY_CHAIN[chain]))].sort()
}

const EXPRESSION = "<expression>"
const SCHEMA_DIR = join(import.meta.dir, "..", "src", "schema")

const TYPE_ALIASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^varchar\b/, "character varying"],
  [/^char\b/, "character"],
  [/^bigserial$/, "bigint"],
  [/^smallserial$/, "smallint"],
  [/^serial$/, "integer"],
  [/^decimal\b/, "numeric"],
  [/^int$/, "integer"],
  [/^int4$/, "integer"],
  [/^int8$/, "bigint"],
  [/^int2$/, "smallint"],
  [/^float8$/, "double precision"],
  [/^float4$/, "real"],
  [/^bool$/, "boolean"],
]

export function normaliseSqlType(raw: string): string {
  const unquoted = raw.replace(/^"public"\./, "").replace(/"/g, "")
  const arraySuffix = unquoted.match(/(\[\])+$/)?.[0] ?? ""
  const base = unquoted
    .slice(0, unquoted.length - arraySuffix.length)
    .trim()
    .toLowerCase()
    .replace(/\s*\(\s*/g, "(")
    .replace(/\s*,\s*/g, ",")
    .replace(/\s*\)/g, ")")
  const aliased = TYPE_ALIASES.reduce((acc, [pattern, name]) => acc.replace(pattern, name), base)
  const timed = /^(timestamp|time)(\(\d+\))?$/.test(aliased) ? `${aliased} without time zone` : aliased
  return `${timed}${arraySuffix}`
}

function columnList(columns: readonly string[]): string {
  return `(${columns.join(", ")})`
}

export function foreignKeyKey(
  columns: readonly string[],
  foreignTable: string,
  foreignColumns: readonly string[],
  onDelete: string,
): string {
  return `${columnList(columns)} -> ${foreignTable}${columnList(foreignColumns)} on delete ${onDelete}`
}

export function uniqueKey(columns: readonly string[], nullsNotDistinct: boolean): string {
  return `${columnList(columns)}${nullsNotDistinct ? " nulls not distinct" : ""}`
}

const dialect = new PgDialect()

export function isNullDefaultExpression(expression: string): boolean {
  return /^null(::[a-z0-9_ ()[\],"]+)?$/i.test(expression.trim())
}

function declaresSqlDefault(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (is(value, SQL)) return !isNullDefaultExpression(dialect.sqlToQuery(value).sql)
  return true
}

function declaredDefault(column: PgColumn): boolean {
  return (
    declaresSqlDefault(column.default) ||
    column.generated !== undefined ||
    column.generatedIdentity !== undefined ||
    /serial$/i.test(column.getSQLType())
  )
}

function indexColumnName(column: unknown): string {
  if (is(column, SQL)) return EXPRESSION
  const name = (column as { name?: unknown }).name
  return typeof name === "string" ? name : EXPRESSION
}

function describeTable(table: PgTable): TableShape {
  const config = getTableConfig(table)
  const columns = Object.fromEntries(
    config.columns.map((column) => [
      column.name,
      { type: normaliseSqlType(column.getSQLType()), notNull: column.notNull, hasDefault: declaredDefault(column) },
    ]),
  )
  const primaryKey =
    config.primaryKeys[0]?.columns.map((column) => column.name) ??
    config.columns.filter((column) => column.primary).map((column) => column.name)
  const foreignKeys = config.foreignKeys.map((fk) => {
    const reference = fk.reference()
    return foreignKeyKey(
      reference.columns.map((column) => column.name),
      getTableConfig(reference.foreignTable).name,
      reference.foreignColumns.map((column) => column.name),
      fk.onDelete ?? "no action",
    )
  })
  const indexes = Object.fromEntries(
    config.indexes.map((idx) => {
      if (!idx.config.name) throw new Error(`${config.name} declares an unnamed index; name it as the migration does`)
      const indexShape: IndexShape = {
        unique: idx.config.unique,
        partial: idx.config.where !== undefined,
        columns: idx.config.columns.map(indexColumnName),
      }
      return [idx.config.name, indexShape]
    }),
  )
  const uniqueIndexKeys = Object.values(indexes)
    .filter((idx) => idx.unique && !idx.partial && !idx.columns.includes(EXPRESSION))
    .map((idx) => uniqueKey(idx.columns, false))
  const uniques = [
    ...config.uniqueConstraints.map((constraint) =>
      uniqueKey(
        constraint.columns.map((column) => column.name),
        constraint.nullsNotDistinct,
      ),
    ),
    ...config.columns
      .filter((column) => column.isUnique)
      .map((column) => uniqueKey([column.name], column.uniqueType === "not distinct")),
    ...uniqueIndexKeys,
  ]
  return {
    columns,
    primaryKey,
    foreignKeys: [...new Set(foreignKeys)].sort(),
    uniques: [...new Set(uniques)].sort(),
    indexes,
  }
}

export function describeDeclaredSchema(modules: readonly Record<string, unknown>[]): SchemaShape {
  const tables: Record<string, TableShape> = {}
  const enums: Record<string, string[]> = {}
  for (const value of modules.flatMap((module) => Object.values(module))) {
    if (is(value, PgTable)) {
      const name = getTableConfig(value).name
      if (tables[name] && value !== findTable(modules, name)) throw new Error(`${name} is declared more than once`)
      tables[name] = describeTable(value)
    } else if (isPgEnum(value)) {
      enums[value.enumName] = [...value.enumValues]
    }
  }
  return { tables, enums }
}

function findTable(modules: readonly Record<string, unknown>[], name: string): PgTable | undefined {
  return modules
    .flatMap((module) => Object.values(module))
    .find((value): value is PgTable => is(value, PgTable) && getTableConfig(value).name === name)
}

async function loadSchemaDirModules(schemaDir: string): Promise<Record<string, unknown>[]> {
  const files = (await readdir(schemaDir)).filter((file) => file.endsWith(".sql.ts")).sort()
  return Promise.all(files.map(async (file) => (await import(join(schemaDir, file))) as Record<string, unknown>))
}

export async function loadDeclaredSchemaModules(
  schemaDirs: readonly string[] = [SCHEMA_DIR],
): Promise<Record<string, unknown>[]> {
  return (await Promise.all(schemaDirs.map(loadSchemaDirModules))).flat()
}

const ON_DELETE: Record<string, string> = {
  a: "no action",
  r: "restrict",
  c: "cascade",
  n: "set null",
  d: "set default",
}

type ColumnRow = {
  table_name: string
  column_name: string
  data_type: string
  not_null: boolean
  default_expression: string | null
  generated: boolean
}
type ConstraintRow = {
  table_name: string
  contype: string
  columns: string[]
  foreign_table: string | null
  foreign_columns: string[] | null
  on_delete: string
}
type IndexRow = {
  table_name: string
  index_name: string
  is_unique: boolean
  is_primary: boolean
  is_partial: boolean
  nulls_not_distinct: boolean
  columns: string[]
}

function emptyTable(): TableShape {
  return { columns: {}, primaryKey: [], foreignKeys: [], uniques: [], indexes: {} }
}

export async function introspectDatabase(sql: Sql): Promise<SchemaShape> {
  const tableRows = await sql<{ table_name: string }[]>`
    SELECT c.relname AS table_name
    FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  `
  const columnRows = await sql<ColumnRow[]>`
    SELECT c.relname AS table_name, a.attname AS column_name,
           format_type(a.atttypid, a.atttypmod) AS data_type,
           a.attnotnull AS not_null,
           pg_get_expr(d.adbin, d.adrelid) AS default_expression,
           (a.attidentity <> '' OR a.attgenerated <> '') AS generated
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum
  `
  const constraintRows = await sql<ConstraintRow[]>`
    SELECT c.relname AS table_name, con.contype::text AS contype,
           ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum ORDER BY k.ord) AS columns,
           fc.relname AS foreign_table,
           CASE WHEN con.contype = 'f' THEN
             ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
                   JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum ORDER BY k.ord)
           END AS foreign_columns,
           con.confdeltype::text AS on_delete
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    LEFT JOIN pg_class fc ON fc.oid = con.confrelid
    WHERE c.relnamespace = 'public'::regnamespace AND con.contype IN ('p', 'f')
  `
  const indexRows = await sql<IndexRow[]>`
    SELECT c.relname AS table_name, ic.relname AS index_name,
           i.indisunique AS is_unique, i.indisprimary AS is_primary,
           i.indpred IS NOT NULL AS is_partial, i.indnullsnotdistinct AS nulls_not_distinct,
           ARRAY(SELECT COALESCE(a.attname::text, ${EXPRESSION})
                 FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(attnum, ord)
                 LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum AND k.attnum > 0
                 WHERE k.ord <= i.indnkeyatts
                 ORDER BY k.ord) AS columns
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_class ic ON ic.oid = i.indexrelid
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  `
  const enumRows = await sql<{ enum_name: string; values: string[] }[]>`
    SELECT t.typname AS enum_name, ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) AS values
    FROM pg_type t
    WHERE t.typnamespace = 'public'::regnamespace AND t.typtype = 'e'
  `
  const tables: Record<string, TableShape> = Object.fromEntries(tableRows.map((row) => [row.table_name, emptyTable()]))
  const tableFor = (name: string): TableShape => tables[name] ?? emptyTable()
  for (const row of columnRows) {
    tableFor(row.table_name).columns[row.column_name] = {
      type: normaliseSqlType(row.data_type),
      notNull: row.not_null,
      hasDefault:
        row.generated || (row.default_expression !== null && !isNullDefaultExpression(row.default_expression)),
    }
  }
  for (const row of constraintRows) {
    const target = tableFor(row.table_name)
    if (row.contype === "p") target.primaryKey = row.columns
    if (row.contype === "f" && row.foreign_table && row.foreign_columns) {
      target.foreignKeys.push(
        foreignKeyKey(row.columns, row.foreign_table, row.foreign_columns, ON_DELETE[row.on_delete] ?? row.on_delete),
      )
    }
  }
  for (const row of indexRows) {
    const target = tableFor(row.table_name)
    target.indexes[row.index_name] = { unique: row.is_unique, partial: row.is_partial, columns: row.columns }
    if (row.is_unique && !row.is_primary && !row.is_partial && !row.columns.includes(EXPRESSION)) {
      target.uniques.push(uniqueKey(row.columns, row.nulls_not_distinct))
    }
  }
  for (const target of Object.values(tables)) {
    target.foreignKeys = [...new Set(target.foreignKeys)].sort()
    target.uniques = [...new Set(target.uniques)].sort()
  }
  return { tables, enums: Object.fromEntries(enumRows.map((row) => [row.enum_name, row.values])) }
}

function describeIndex(idx: IndexShape): string {
  return `unique=${idx.unique} partial=${idx.partial} on ${columnList(idx.columns)}`
}

function sameIndex(a: IndexShape, b: IndexShape): boolean {
  return describeIndex(a) === describeIndex(b)
}

function diffColumns(name: string, declared: TableShape, actual: TableShape): string[] {
  const names = [...new Set([...Object.keys(declared.columns), ...Object.keys(actual.columns)])].sort()
  return names.flatMap((column) => {
    const want = declared.columns[column]
    const have = actual.columns[column]
    const label = `column ${name}.${column}`
    if (!have) return [`${label}: declared in Drizzle but missing from the migrated database`]
    if (!want) return [`${label}: present in the migrated database but not declared in Drizzle`]
    return [
      ...(want.type === have.type
        ? []
        : [`${label}: type is ${want.type} in Drizzle but ${have.type} in the migrated database`]),
      ...(want.notNull === have.notNull
        ? []
        : [
            `${label}: ${want.notNull ? "NOT NULL" : "nullable"} in Drizzle but ${have.notNull ? "NOT NULL" : "nullable"} in the migrated database`,
          ]),
      ...(want.hasDefault === have.hasDefault
        ? []
        : [
            `${label}: ${want.hasDefault ? "has a SQL default" : "has no SQL default"} in Drizzle but ${have.hasDefault ? "has one" : "none"} in the migrated database`,
          ]),
    ]
  })
}

function diffKeys(name: string, declared: TableShape, actual: TableShape): string[] {
  const primary =
    columnList(declared.primaryKey) === columnList(actual.primaryKey)
      ? []
      : [
          `table ${name}: primary key is ${columnList(declared.primaryKey)} in Drizzle but ${columnList(actual.primaryKey)} in the migrated database`,
        ]
  const missingForeign = declared.foreignKeys
    .filter((fk) => !actual.foreignKeys.includes(fk))
    .map((fk) => ({
      fk,
      text: `foreign key ${name} ${fk}: declared in Drizzle but missing from the migrated database`,
    }))
  const extraForeign = actual.foreignKeys
    .filter((fk) => !declared.foreignKeys.includes(fk))
    .map((fk) => ({
      fk,
      text: `foreign key ${name} ${fk}: present in the migrated database but not declared in Drizzle`,
    }))
  const foreign = [...missingForeign, ...extraForeign]
    .sort((a, b) => a.fk.localeCompare(b.fk) || a.text.localeCompare(b.text))
    .map((entry) => entry.text)
  const uniques = declared.uniques
    .filter((key) => !actual.uniques.includes(key))
    .map((key) => `unique key ${name} ${key}: declared in Drizzle but missing from the migrated database`)
  return [...primary, ...foreign, ...uniques]
}

function diffIndexes(name: string, declared: TableShape, actual: TableShape): string[] {
  return Object.keys(declared.indexes)
    .sort()
    .flatMap((indexName) => {
      const want = declared.indexes[indexName]!
      const have = actual.indexes[indexName]
      const label = `index ${name}.${indexName}`
      if (!have) return [`${label}: declared in Drizzle but missing from the migrated database`]
      if (sameIndex(want, have)) return []
      return [`${label}: is ${describeIndex(want)} in Drizzle but ${describeIndex(have)} in the migrated database`]
    })
}

function diffTables(declared: SchemaShape, actual: SchemaShape, sqlManaged: readonly string[]): string[] {
  const managed = new Set(sqlManaged)
  const names = [...new Set([...Object.keys(declared.tables), ...Object.keys(actual.tables), ...managed])].sort()
  return names.flatMap((name) => {
    const want = declared.tables[name]
    const have = actual.tables[name]
    if (managed.has(name)) {
      if (want) return [`table ${name}: listed as SQL-managed but also declared in Drizzle`]
      if (!have) return [`table ${name}: listed as SQL-managed but missing from the migrated database`]
      return []
    }
    if (!have) return [`table ${name}: declared in Drizzle but missing from the migrated database`]
    if (!want)
      return [`table ${name}: present in the migrated database but not declared in Drizzle or listed as SQL-managed`]
    return [...diffKeys(name, want, have), ...diffColumns(name, want, have), ...diffIndexes(name, want, have)]
  })
}

function diffEnums(declared: SchemaShape, actual: SchemaShape): string[] {
  return Object.keys(declared.enums)
    .sort()
    .flatMap((name) => {
      const want = declared.enums[name]!
      const have = actual.enums[name]
      if (!have) return [`enum ${name}: declared in Drizzle but missing from the migrated database`]
      if (columnList(want) === columnList(have)) return []
      return [
        `enum ${name}: values are ${columnList(want)} in Drizzle but ${columnList(have)} in the migrated database`,
      ]
    })
}

export function diffSchemaShapes(declared: SchemaShape, actual: SchemaShape, sqlManaged: readonly string[]): string[] {
  return [...diffTables(declared, actual, sqlManaged), ...diffEnums(declared, actual)]
}
