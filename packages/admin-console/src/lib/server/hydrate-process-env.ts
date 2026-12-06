import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { hydratePackageDotenvFromDisk } from "../../../scripts/hydrate-package-dotenv.mjs"

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
hydratePackageDotenvFromDisk(packageRoot)
