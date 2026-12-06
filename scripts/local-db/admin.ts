import { SQL } from "bun"

export function adminUrlFor(adminUrl: string, database: string): string {
  const url = new URL(adminUrl)
  url.pathname = `/${database}`
  return url.toString()
}

export async function withAdmin<T>(url: string, run: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(url)
  try {
    return await run(sql)
  } finally {
    await sql.close()
  }
}
