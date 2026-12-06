import fs from "node:fs"
import path from "node:path"
import { run as vectors } from "./vectors.mjs"
import { run as schemas } from "./schemas.mjs"
import { run as signed } from "./signed.mjs"
import { run as gateway } from "./gateway.mjs"

const OUT = process.argv[2]
if (!OUT) throw new Error("usage: gen-user-key-fixtures.mjs <output directory>")
const write = (name, data) => fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 2) + "\n")

vectors(write)
schemas(write)
signed(write)
gateway(write)
