const PLAIN_IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/
const SUPERUSER_ROLES = new Set(["postgres"])

export type DatabaseTarget = {
  readonly role: string
  readonly password: string
  readonly database: string
}

export function parseEnvFile(text: string): Record<string, string> {
  const entries = text.split(/\r?\n/).flatMap((line) => {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!match || line.trimStart().startsWith("#")) return []
    const value = match[2]!.replace(/^(["'])(.*)\1$/, "$2")
    return [[match[1]!, value] as const]
  })
  return Object.fromEntries(entries)
}

export function sqlIdentifier(name: string): string {
  if (!PLAIN_IDENTIFIER.test(name)) throw new Error(`"${name}" is not a plain lowercase identifier`)
  return `"${name}"`
}

export function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export function databaseTarget(key: string, raw: string | undefined): DatabaseTarget {
  if (!raw) throw new Error(`${key} is not set`)
  const url = URL.parse(raw)
  if (!url || !url.protocol.startsWith("postgres")) throw new Error(`${key} is not a postgres:// URL`)
  const role = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""))
  if (!password) throw new Error(`${key} has no password`)
  if (!database) throw new Error(`${key} has no database name`)
  sqlIdentifier(role)
  sqlIdentifier(database)
  if (SUPERUSER_ROLES.has(role)) {
    throw new Error(`${key} must log in as a dedicated non-superuser role, not "${role}"`)
  }
  return { role, password, database }
}
