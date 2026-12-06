#!/usr/bin/env bun
import { $ } from "bun"
import { randomBytes } from "node:crypto"
import { rm } from "node:fs/promises"
import path from "node:path"
import { createClient } from "@hey-api/openapi-ts"
import { codegenInput, contractConstants, parseContract } from "./codegen-input.js"
import { useSharedSseRuntime } from "./codegen-sse.js"
import { syncGeneratedTree } from "./codegen-sync.js"

const PACKAGE_ROOT = path.resolve(import.meta.dir, "..")
const CONTRACT = path.resolve(PACKAGE_ROOT, "..", "openapi.v1.json")
const VERSION_FILE = path.resolve(PACKAGE_ROOT, "..", "..", "..", "release", "version.json")
const GENERATED_DIR = "./src/generated"
const STAGING_PARENT = path.join(PACKAGE_ROOT, "node_modules", ".cache")
const CONSTANTS_FILE = "contract.gen.ts"
const ENGINE_DEFAULT_URL = "http://127.0.0.1:4096"

const typesPlugin = { name: "@hey-api/typescript", exportFromIndex: false } as const

const sdkPlugin = {
  name: "@hey-api/sdk",
  exportFromIndex: false,
  auth: false,
  paramsStructure: "flat",
  operations: { strategy: "single", containerName: "EngineApi", methods: "instance" },
} as const

const zodPlugin = {
  name: "zod",
  exportFromIndex: false,
  compatibilityVersion: 4,
  requests: false,
  definitions: true,
  responses: true,
} as const

const fetchClientPlugin = {
  name: "@hey-api/client-fetch",
  exportFromIndex: false,
  baseUrl: ENGINE_DEFAULT_URL,
} as const

async function readJson(file: string): Promise<unknown> {
  const text = await Bun.file(file).text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${file} is not valid JSON`)
  }
}

async function generateInto(stagingDir: string): Promise<void> {
  const contract = parseContract(await readJson(CONTRACT))
  await createClient({
    input: { path: codegenInput(contract) },
    output: {
      path: stagingDir,
      tsConfigPath: path.join(PACKAGE_ROOT, "tsconfig.json"),
      clean: true,
    },
    plugins: [typesPlugin, zodPlugin, sdkPlugin, fetchClientPlugin],
  })
  await useSharedSseRuntime(stagingDir)
  await Bun.write(path.join(stagingDir, CONSTANTS_FILE), contractConstants(contract, await readJson(VERSION_FILE)))
  await $`bun prettier --write --with-node-modules ${stagingDir}`
}

async function generate(): Promise<void> {
  process.chdir(PACKAGE_ROOT)
  const stagingDir = path.join(STAGING_PARENT, `codegen-staging-${randomBytes(6).toString("hex")}`)
  try {
    await generateInto(stagingDir)
    await syncGeneratedTree(stagingDir, path.join(PACKAGE_ROOT, GENERATED_DIR))
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}

await generate()
