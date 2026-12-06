import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { CLIENT_HEADER, WORKSPACE_HEADER, codegenInput, contractConstants, parseContract } from "./codegen-input.js"

const SDK_DIR = path.resolve(import.meta.dir, "../..")
const specText = readFileSync(path.join(SDK_DIR, "openapi.v1.json"), "utf8")
const contract = parseContract(JSON.parse(specText))
const generatedDir = path.join(import.meta.dir, "../src/generated")
const generatedSdk = readFileSync(path.join(generatedDir, "sdk.gen.ts"), "utf8")
const generatedConstants = readFileSync(path.join(generatedDir, "contract.gen.ts"), "utf8")

describe("codegen input", () => {
  const stripped = codegenInput(contract)
  const strippedText = JSON.stringify(stripped)

  it("removes both handshake headers from the codegen input", () => {
    expect(strippedText).not.toContain("#/components/parameters/ClientHeader")
    expect(strippedText).not.toContain("#/components/parameters/WorkspaceHeader")
    expect(Object.keys(stripped.components.parameters)).not.toContain("ClientHeader")
    expect(Object.keys(stripped.components.parameters)).not.toContain("WorkspaceHeader")
    expect(strippedText).not.toContain(`"name":"${CLIENT_HEADER}"`)
    expect(strippedText).not.toContain(`"name":"${WORKSPACE_HEADER}"`)
  })

  it("keeps every path and the other parameters", () => {
    expect(Object.keys(stripped.paths)).toEqual(Object.keys(contract.paths))
    expect(Object.keys(stripped.components.parameters)).toContain("sessionId")
  })

  it("never changes the contract file itself", () => {
    expect(JSON.parse(specText)).toEqual(contract)
    expect(specText).toContain("#/components/parameters/ClientHeader")
  })

  it("strips an inline handshake header too", () => {
    const inline = parseContract({
      ...contract,
      paths: {
        "/api/v1/x": {
          get: {
            operationId: "x",
            parameters: [
              { name: CLIENT_HEADER, in: "header" },
              { name: "limit", in: "query" },
            ],
          },
        },
      },
    })
    expect(codegenInput(inline).paths).toEqual({
      "/api/v1/x": { get: { operationId: "x", parameters: [{ name: "limit", in: "query" }] } },
    })
  })

  it("matches the committed generated constants", () => {
    const version = JSON.parse(readFileSync(path.resolve(SDK_DIR, "../../release/version.json"), "utf8"))
    const expected = contractConstants(contract, version)
    const normalise = (text: string) => text.replace(/\s+/g, "")
    expect(normalise(generatedConstants)).toBe(normalise(expected))
  })

  it("generated one flat EngineApi with a method per operation and no header parameters", () => {
    const operationIds = Object.values(contract.paths).flatMap((item) =>
      Object.values(item).flatMap((operation) =>
        typeof operation === "object" && operation !== null && "operationId" in operation
          ? [String(operation.operationId)]
          : [],
      ),
    )
    expect(generatedSdk).toContain("export class EngineApi")
    expect(operationIds.filter((id) => !generatedSdk.includes(`public ${id}<`))).toEqual([])
    expect(generatedSdk).not.toMatch(/xEllmgateClient|"x-ellmgate-client"|"x-ellmgate-workspace"/)
  })
})
