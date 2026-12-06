import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { createPublicKey, verify } from "node:crypto"
import { z } from "zod"
import { License } from "@vindcom/platform-core/schemas/license"
import { HEARTBEAT_HMAC_HEADER, signHeartbeatPayload } from "@vindcom/platform-core/security/heartbeat-integrity"
import { encryptLicenseRequestPayload } from "@vindcom/platform-core/security/request-envelope-encryption"
import { EntitlementTokenResponseSchema } from "./entitlement-token"
import { ACTIVATION_ERROR_CODE_HEADER, ActivationServerErrorCodeSchema } from "./activation-error-codes"
import { ActivationHttpError } from "./activation-http"
import { fetchActivationLicenseStatus } from "./activation-client"
import { postActivationHeartbeat } from "./activation-heartbeat-client"
import { activationFixtureData, readActivationFixture } from "./activation-contract-fixtures/read-fixture"
import {
  committedSums,
  fixtureJsonNames,
  fixtureSha256,
  jsonSchemaDifferences,
  openRequestEnvelope,
  parseJsonSchemaNode,
  sha256HexOfText,
} from "./activation-contract-fixtures/contract-checks"

const RETIRED_FEATURE_KEYS = ["sast", "customBranding", "collectiveIntelligence"]

function sortedKeys(value: Record<string, unknown>): string[] {
  return Object.keys(value).sort()
}

describe("activation contract: field-by-field comparison with the golden fixtures", () => {
  test("heartbeat.json parses losslessly with HeartbeatResponseSchema", () => {
    const data = activationFixtureData("heartbeat.json")
    const parsed = License.HeartbeatResponseSchema.parse(data)
    expect(sortedKeys(parsed)).toEqual(sortedKeys(data))
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(data)
  })

  test("status.json parses losslessly with StatusResponseSchema", () => {
    const data = activationFixtureData("status.json")
    const parsed = License.StatusResponseSchema.parse(data)
    expect(sortedKeys(parsed)).toEqual(sortedKeys(data))
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(data)
  })

  test("verify.json, activate.json, activate-community.json and register.json parse losslessly", () => {
    const cases: Array<[string, z.ZodTypeAny]> = [
      ["verify.json", License.VerifyResponseSchema],
      ["activate.json", License.ActivationResponseSchema],
      ["activate-community.json", License.CommunityActivateResponseSchema],
      ["register.json", License.SelfRegisterResponseSchema],
    ]
    for (const [name, schema] of cases) {
      const data = activationFixtureData(name)
      expect(JSON.parse(JSON.stringify(schema.parse(data)))).toEqual(data)
    }
  })

  test("fixture features use only current feature keys", () => {
    for (const name of ["heartbeat.json", "status.json", "activate.json", "activate-community.json"]) {
      const features = License.FeaturesSchema.parse(activationFixtureData(name).features)
      const keys = Object.keys(features)
      expect(keys.filter((key) => RETIRED_FEATURE_KEYS.includes(key))).toEqual([])
      expect(keys.sort()).toEqual(Object.keys(License.UNLICENSED_FEATURES).sort())
    }
  })

  test("deactivate.json is the success envelope", () => {
    expect(readActivationFixture("deactivate.json")).toEqual({ data: { success: true } })
  })
})

describe("activation contract: entitlement fixtures", () => {
  const DeploymentKeysSchema = z.object({
    keys: z
      .array(
        z.object({
          kid: z.string().min(1).max(128),
          publicKeyPem: z.string().min(1),
          status: z.enum(["active", "retired"]),
        }),
      )
      .min(1),
  })

  test("entitlement-token.json parses with the broker schema", () => {
    const parsed = EntitlementTokenResponseSchema.parse(activationFixtureData("entitlement-token.json"))
    expect(parsed.token.kid.startsWith("dpl_")).toBe(true)
  })

  test("deployment-public-key.json lists pinned keys by kid", () => {
    const parsed = DeploymentKeysSchema.parse(activationFixtureData("deployment-public-key.json"))
    expect(parsed.keys[0]?.publicKeyPem).toContain("BEGIN PUBLIC KEY")
    expect(() => createPublicKey(parsed.keys[0]?.publicKeyPem ?? "")).not.toThrow()
  })

  test("egt-vector.json verifies and carries the current module and feature set", () => {
    const VectorSchema = z.object({
      publicKeyPem: z.string(),
      token: z.object({ payload: z.string(), signature: z.string(), kid: z.string() }),
      claims: z.object({ v: z.literal(1), tenantId: z.string().uuid(), modules: z.array(z.string()) }).passthrough(),
    })
    const vector = VectorSchema.parse(readActivationFixture("egt-vector.json"))
    const signatureValid = verify(
      null,
      Buffer.from(vector.token.payload),
      createPublicKey(vector.publicKeyPem),
      Buffer.from(vector.token.signature, "base64url"),
    )
    expect(signatureValid).toBe(true)
    const claims: unknown = JSON.parse(Buffer.from(vector.token.payload, "base64url").toString("utf8"))
    expect(claims).toEqual(vector.claims)
    expect(vector.claims.modules).toContain("collective-intelligence")
    expect(vector.claims.modules).not.toContain("appsec")
    const featureKeys = Object.keys(z.object({ features: z.record(z.string(), z.boolean()) }).parse(claims).features)
    expect(featureKeys.filter((key) => RETIRED_FEATURE_KEYS.includes(key))).toEqual([])
  })
})

const WIRE_SCHEMAS_WITHOUT_CONSOLE_COUNTERPART = ["StatusRequest"]

const CONSOLE_WIRE_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  ActivationRequest: License.ActivationRequestSchema,
  ActivationAttributionRecord: License.ActivationAttributionRecordSchema,
  ActivationResponse: License.ActivationResponseSchema,
  CommunityActivateResponse: License.CommunityActivateResponseSchema,
  SelfRegisterRequest: License.SelfRegisterRequestSchema,
  SelfRegisterResponse: License.SelfRegisterResponseSchema,
  CommunitySelfRegisterRequest: License.CommunitySelfRegisterRequestSchema,
  HeartbeatRequest: License.HeartbeatRequestSchema,
  HeartbeatResponse: License.HeartbeatResponseSchema,
  DeactivationRequest: License.DeactivationRequestSchema,
  VerifyRequest: License.VerifyRequestSchema,
  VerifyResponse: License.VerifyResponseSchema,
  StatusResponse: License.StatusResponseSchema,
  Features: License.FeaturesSchema,
  EnterpriseLicenseRequestPayload: License.EnterpriseLicenseRequestPayloadSchema,
  EncryptedRequestEnvelope: License.EncryptedRequestEnvelopeSchema,
  EnterpriseLicenseRequestSubmitResponse: License.EnterpriseLicenseRequestSubmitResponseSchema,
  RequestEncryptionKeyResponse: License.RequestEncryptionKeyResponseSchema,
}

const ACTIVATION_URL = "https://activation.example.com"
const VECTOR_TENANT_ID = "11111111-2222-4333-8444-555555555555"
const VECTOR_TENANT_API_KEY = `ellmgate_${"5a".repeat(32)}`

describe("activation contract: fixture checksums and wire schemas", () => {
  test("SHA256SUMS lists every JSON fixture and each copy hashes to its published sum", () => {
    const sums = committedSums()
    expect([...sums.keys()].sort()).toEqual(fixtureJsonNames())
    for (const [name, sum] of sums) {
      expect(`${name} ${fixtureSha256(name)}`).toBe(`${name} ${sum}`)
    }
  })

  test("the console schemas match the activation server's wire schemas field by field", () => {
    const wire = z.record(z.string(), z.unknown()).parse(readActivationFixture("wire-schemas.json"))
    expect(Object.keys(wire).sort()).toEqual(
      [...Object.keys(CONSOLE_WIRE_SCHEMAS), ...WIRE_SCHEMAS_WITHOUT_CONSOLE_COUNTERPART].sort(),
    )
    for (const [name, schema] of Object.entries(CONSOLE_WIRE_SCHEMAS)) {
      const local = parseJsonSchemaNode(z.toJSONSchema(schema, { unrepresentable: "any" }))
      expect(jsonSchemaDifferences(name, parseJsonSchemaNode(wire[name]), local)).toEqual([])
    }
  })
})

describe("activation contract: Enterprise licence request fixtures", () => {
  const VectorSchema = z.object({
    keyId: z.string(),
    publicKeySpkiBase64: z.string(),
    privateKeyPkcs8Base64: z.string(),
    envelope: License.EncryptedRequestEnvelopeSchema,
    plaintext: z.string(),
  })
  const vector = VectorSchema.parse(readActivationFixture("request-envelope-vector.json"))

  test("request-encryption-key.json carries the vector key, named by the SHA-256 of its SPKI", () => {
    const key = License.RequestEncryptionKeyResponseSchema.parse(activationFixtureData("request-encryption-key.json"))
    expect(key).toEqual({ keyId: vector.keyId, publicKey: vector.publicKeySpkiBase64 })
    expect(sha256HexOfText(key.publicKey)).toBe(key.keyId)
  })

  test("request-enterprise.json parses losslessly as the pending submit response", () => {
    const data = activationFixtureData("request-enterprise.json")
    expect(License.EnterpriseLicenseRequestSubmitResponseSchema.parse(data)).toEqual({
      requestId: String(data.requestId),
      status: "pending",
    })
  })

  test("the vector envelope opens to a payload the console schema accepts", async () => {
    expect(vector.envelope.keyId).toBe(vector.keyId)
    expect(await openRequestEnvelope(vector.privateKeyPkcs8Base64, vector.envelope)).toBe(vector.plaintext)
    const payload: unknown = JSON.parse(vector.plaintext)
    expect(License.EnterpriseLicenseRequestPayloadSchema.parse(payload)).toEqual(payload)
  })

  test("an envelope sealed by the console opens with the vector private key", async () => {
    const payload = License.EnterpriseLicenseRequestPayloadSchema.parse(JSON.parse(vector.plaintext))
    const sealed = await encryptLicenseRequestPayload(vector.publicKeySpkiBase64, vector.keyId, payload)
    expect(License.SubmitEnterpriseLicenseRequestSchema.parse(sealed)).toEqual(sealed)
    expect(await openRequestEnvelope(vector.privateKeyPkcs8Base64, sealed)).toBe(vector.plaintext)
  })
})

describe("activation contract: heartbeat HMAC vector", () => {
  const HmacVectorSchema = z.object({
    header: z.string(),
    hkdfInfo: z.string(),
    tenantApiKey: z.string(),
    tenantId: z.string().uuid(),
    body: z.string(),
    signature: z.string().regex(/^[0-9a-f]{64}$/),
  })
  const vector = HmacVectorSchema.parse(readActivationFixture("heartbeat-hmac-vector.json"))

  test("the console signs the vector body to the published signature under the published header", async () => {
    expect(vector.header).toBe(HEARTBEAT_HMAC_HEADER)
    expect(vector.hkdfInfo).toBe(`ellmgate:license:heartbeat:${vector.tenantId}`)
    expect(License.HeartbeatRequestSchema.safeParse(JSON.parse(vector.body)).success).toBe(true)
    expect(await signHeartbeatPayload(vector.body, vector.tenantApiKey, vector.tenantId)).toBe(vector.signature)
  })
})

describe("activation contract: error exchanges", () => {
  const ExchangeSchema = z.object({
    status: z.number().int(),
    code: ActivationServerErrorCodeSchema,
    body: z.object({ error: z.string().min(1) }).passthrough(),
  })
  const exchanges = z.record(z.string(), ExchangeSchema).parse(readActivationFixture("error-exchanges.json"))
  let restore: (() => void) | null = null

  afterEach(() => {
    restore?.()
    restore = null
  })

  function exchange(name: string): z.infer<typeof ExchangeSchema> {
    const found = exchanges[name]
    if (!found) throw new Error(`error-exchanges.json has no ${name} exchange`)
    return found
  }

  function serve(name: string, withCode: boolean): void {
    restore?.()
    const { status, code, body } = exchange(name)
    const headers = withCode ? { [ACTIVATION_ERROR_CODE_HEADER]: code } : undefined
    const spy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(body, { status, headers }))
    restore = () => spy.mockRestore()
  }

  async function heartbeatDelivery(name: string, withCode: boolean) {
    serve(name, withCode)
    return postActivationHeartbeat({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: VECTOR_TENANT_API_KEY,
      payload: { tenantId: VECTOR_TENANT_ID, licenseKey: "IRB-KEY" },
    })
  }

  test.each([
    ["heartbeat-signature-required", "hmac_signature"],
    ["heartbeat-signature-invalid", "hmac_signature"],
    ["heartbeat-no-active-license", "no_active_license"],
  ] as const)("%s is read as the %s refusal by code and by its pinned text", async (name, refusal) => {
    for (const withCode of [true, false]) {
      expect(await heartbeatDelivery(name, withCode)).toMatchObject({ kind: "rejected", status: 403, refusal })
    }
  })

  test("the no-active-licence heartbeat refusal carries a suspended status the console applies", async () => {
    const delivery = await heartbeatDelivery("heartbeat-no-active-license", true)
    expect(delivery).toMatchObject({ kind: "rejected", data: { status: "suspended", warnings: [] } })
  })

  test.each([
    ["status-no-active-license", "activation_rejected", 422],
    ["status-license-key-query", "activation_rejected", 422],
    ["status-unknown-bearer", "activation_unauthorized", 502],
  ] as const)("%s becomes the house %s refusal", async (name, code, status) => {
    serve(name, true)
    const thrown = await fetchActivationLicenseStatus({
      activationServerUrl: ACTIVATION_URL,
      tenantApiKey: VECTOR_TENANT_API_KEY,
    }).then(
      () => null,
      (error: unknown) => error,
    )
    if (!(thrown instanceof ActivationHttpError)) throw new Error("expected an ActivationHttpError")
    expect(thrown.upstreamCode).toBe(exchange(name).code)
    expect(thrown.body).toMatchObject({ code, status })
    expect(thrown.body.message).not.toBe(exchange(name).body.error)
  })
})
