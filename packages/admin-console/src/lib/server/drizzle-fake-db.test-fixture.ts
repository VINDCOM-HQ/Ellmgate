import { Column, Param, StringChunk, getTableColumns, getTableName, is } from "drizzle-orm"

export type FakeRow = Record<string, unknown>

function flattenChunks(node: unknown, out: unknown[]): void {
  const candidate = node as { queryChunks?: unknown[] } | null
  if (candidate && typeof candidate === "object" && Array.isArray(candidate.queryChunks)) {
    for (const chunk of candidate.queryChunks) flattenChunks(chunk, out)
    return
  }
  out.push(node)
}

interface Equality {
  readonly column: unknown
  readonly value: unknown
}

function equalityConstraints(condition: unknown): Equality[] {
  if (condition === undefined || condition === null) return []
  const flat: unknown[] = []
  flattenChunks(condition, flat)
  const found: Equality[] = []
  for (let index = 0; index + 2 < flat.length; index += 1) {
    const column = flat[index]
    const operator = flat[index + 1]
    const param = flat[index + 2]
    if (!is(column, Column)) continue
    if (!is(operator, StringChunk)) continue
    if ((operator as unknown as { value: string[] }).value.join("") !== " = ") continue
    if (!is(param, Param)) continue
    found.push({ column, value: (param as unknown as { value: unknown }).value })
  }
  return found
}

function rowMatches(row: FakeRow, table: unknown, constraints: readonly Equality[]): boolean {
  const columns = Object.entries(getTableColumns(table as never)) as Array<[string, unknown]>
  for (const constraint of constraints) {
    const entry = columns.find(([, column]) => column === constraint.column)
    if (!entry) continue
    if (row[entry[0]] !== constraint.value) return false
  }
  return true
}

export function makeFakeDb(fixtures: ReadonlyMap<string, FakeRow[]>) {
  return {
    select(projection?: Record<string, unknown>) {
      let table: unknown
      let tableName = ""
      let constraints: readonly Equality[] = []
      let cap = Number.POSITIVE_INFINITY
      const builder: Record<string, unknown> = {
        from(source: unknown) {
          table = source
          tableName = getTableName(source as never)
          return builder
        },
        where(condition: unknown) {
          constraints = equalityConstraints(condition)
          return builder
        },
        limit(value: number) {
          cap = value
          return builder
        },
        orderBy: () => builder,
        then(resolve: (rows: FakeRow[]) => unknown) {
          const rows = (fixtures.get(tableName) ?? [])
            .filter((row) => rowMatches(row, table, constraints))
            .slice(0, cap)
            .map((row) => {
              if (!projection) return { ...row }
              const picked: FakeRow = {}
              for (const key of Object.keys(projection)) picked[key] = row[key]
              return picked
            })
          return Promise.resolve(resolve(rows))
        },
      }
      return builder
    },
  }
}
