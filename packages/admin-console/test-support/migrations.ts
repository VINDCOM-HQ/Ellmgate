import path from "node:path"
import { fileURLToPath } from "node:url"

export {
  parseMigrationStatements,
  resolveMigrationsDir,
  runMigrationChains,
  runMigrations,
  type MigrationChain,
  type Sql,
} from "../scripts/run-migrations.ts"
export {
  communityConsoleMigrationChain,
  consoleMigrationChains,
  findEnterpriseConsoleMigrationsDir,
} from "../scripts/enterprise-console-migrations.ts"

export const ADMIN_CONSOLE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
