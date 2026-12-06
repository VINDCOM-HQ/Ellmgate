import { describe, expect, it } from "bun:test"
import path from "node:path"
import {
  ENGINE_ENROLLMENT_DIRECTORY,
  EnrollmentLifecycle,
  FIXTURE_DIRECTORY,
  encodeRegistry,
  engineDocument,
  loadContract,
  parsePolicy,
} from "./contract"

interface FixtureCase {
  readonly name: string
  readonly value: Record<string, unknown>
  readonly expected?: Record<string, unknown>
}

async function engineSource(file: string): Promise<string> {
  return Bun.file(path.join(ENGINE_ENROLLMENT_DIRECTORY, file)).text()
}

function rustConstant(source: string, name: string): string {
  const match = new RegExp(`const ${name}: &str = r?"([^"]+)";`).exec(source)
  if (!match?.[1]) throw new Error(`Engine constant ${name} not found`)
  return match[1]
}

describe("MDM policy value contract", () => {
  it("matches the value names and fields the engine maps onto EnrollmentPolicy", async () => {
    const contract = await loadContract()
    const source = await engineSource("policy.rs")
    const block = /const POLICY_VALUES: \[\(&str, &str\); \d+\] = \[([\s\S]*?)\];/.exec(source)?.[1] ?? ""
    const enginePairs = [...block.matchAll(/\("(\w+)",\s*"(\w+)"\)/g)].map((match) => [match[1], match[2]])
    expect(enginePairs.length).toBeGreaterThan(0)
    expect(contract.values.map((entry) => [entry.name, entry.field])).toEqual(enginePairs)
  })

  it("covers every field of the shared EnrollmentPolicy schema and nothing else", async () => {
    const contract = await loadContract()
    expect(contract.values.map((entry) => entry.field).sort()).toEqual(
      Object.keys(EnrollmentLifecycle.Policy.shape).sort(),
    )
    expect(contract.values.filter((entry) => entry.required).map((entry) => entry.field)).toEqual(["consoleUrl"])
  })

  it("uses native types that agree with each encoding", async () => {
    const contract = await loadContract()
    for (const entry of contract.values) {
      const flag = entry.encoding === "flag"
      expect(entry.registryType).toBe(flag ? "REG_DWORD" : "REG_SZ")
      expect(entry.plistType).toBe(flag ? "boolean" : "string")
    }
  })

  it("matches the machine locations the engine reads", async () => {
    const contract = await loadContract()
    const source = await engineSource("acl.rs")
    expect(rustConstant(source, "MACHINE_POLICY_KEY")).toBe(contract.registry.key)
    expect(rustConstant(source, "MACHINE_POLICY_DOMAIN")).toBe(contract.preferenceDomain)
    expect(rustConstant(source, "MACHINE_POLICY_FILE")).toBe(contract.machinePolicyFile)
    expect(rustConstant(source, "MACHINE_RECORD_FILE")).toBe(contract.machineRecordFile)
  })

  it("can express every valid golden policy through managed values and reads it back unchanged", async () => {
    const contract = await loadContract()
    const fixture = (await Bun.file(path.join(FIXTURE_DIRECTORY, "enrollment-policy.json")).json()) as {
      valid: FixtureCase[]
      invalid: FixtureCase[]
    }
    expect(fixture.valid.length).toBeGreaterThan(0)
    for (const testCase of fixture.valid) {
      const document = engineDocument(contract, encodeRegistry(contract, testCase.value))
      const parsed = parsePolicy(document)
      expect(parsed, testCase.name).toEqual({ success: true, data: testCase.expected as EnrollmentLifecycle.Policy })
    }
  })

  it("cannot express a policy that carries a token or an unknown field", async () => {
    const contract = await loadContract()
    expect(() => encodeRegistry(contract, { consoleUrl: "https://console.example.com", token: "egt_a.b" })).toThrow()
    expect(() =>
      encodeRegistry(contract, { consoleUrl: "https://console.example.com", enrollmentSecret: "x" }),
    ).toThrow()
  })

  it("treats a wrongly typed managed value as malformed, like the engine", async () => {
    const contract = await loadContract()
    expect(engineDocument(contract, new Map([["ConsoleUrl", { kind: "number", value: 1 }]]))).toBeNull()
    expect(engineDocument(contract, new Map([["AllowUserEnrollment", { kind: "text", value: "0" }]]))).toBeNull()
    expect(engineDocument(contract, new Map([["PinnedKeys", { kind: "text", value: "not json" }]]))).toBeNull()
  })
})
