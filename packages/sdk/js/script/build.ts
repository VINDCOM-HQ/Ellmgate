#!/usr/bin/env bun
import { $ } from "bun"
import path from "path"
import { fileURLToPath } from "url"
import { vendorSharedSse, writePublishManifest } from "./package-dist.js"

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = path.resolve(dir, "../../..")
const outDir = path.join(dir, "dist")
process.chdir(dir)

await $`bun run codegen`
await $`rm -rf dist`
await $`bun tsc`
await vendorSharedSse(outDir, path.join(repoRoot, "packages/util/src/sse.ts"))
writePublishManifest(dir, repoRoot, outDir)
