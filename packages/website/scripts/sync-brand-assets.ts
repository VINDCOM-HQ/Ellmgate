import { copyFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { BRAND_COPIES, BRANDING_MASTERS_DIR } from "../src/data/brand"

const packageDir = fileURLToPath(new URL("..", import.meta.url))
const mastersDir = join(packageDir, BRANDING_MASTERS_DIR)

for (const copy of BRAND_COPIES) {
  const target = join(packageDir, copy.site)
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(join(mastersDir, copy.master), target)
  process.stdout.write(`${copy.master} -> ${copy.site}\n`)
}
