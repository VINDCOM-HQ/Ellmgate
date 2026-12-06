import { License } from "@vindcom/platform-core/schemas/license"
import { encryptLicenseRequestPayload } from "@vindcom/platform-core/security/request-envelope-encryption"
import { fetchActivationServer, readActivationEnvelope, throwActivationHttpError } from "#lib/server/activation-http.ts"

export {
  ActivationContractError,
  ActivationHttpError,
  ActivationTransportError,
  assertActivationServerUrlAllowed,
  classifyActivationTransport,
  ELLMGATE_ACTIVATION_SERVER_URL,
  resolveActivationServerUrl,
} from "#lib/server/activation-http.ts"

const ACCEPT_HEADERS = { Accept: "application/json" } as const
const JSON_HEADERS = { ...ACCEPT_HEADERS, "Content-Type": "application/json" } as const

function bearerHeaders(tenantApiKey: string): Record<string, string> {
  return { ...JSON_HEADERS, Authorization: `Bearer ${tenantApiKey}` }
}

export async function verifyActivationLicenseKey(params: {
  activationServerUrl: string
  tenantApiKey: string
  licenseKey: string
}): Promise<License.VerifyResponse> {
  const response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/verify", {
    method: "POST",
    headers: bearerHeaders(params.tenantApiKey),
    body: JSON.stringify({ licenseKey: params.licenseKey.trim() } satisfies License.VerifyRequest),
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(response, License.VerifyResponseSchema, "license verify")
}

export async function fetchActivationLicenseStatus(params: {
  activationServerUrl: string
  tenantApiKey: string
}): Promise<License.StatusResponse> {
  const response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/status", {
    method: "GET",
    headers: { ...ACCEPT_HEADERS, Authorization: `Bearer ${params.tenantApiKey}` },
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(response, License.StatusResponseSchema, "license status")
}

export async function activateActivationLicenseKey(params: {
  activationServerUrl: string
  tenantApiKey: string
  request: License.ActivationRequest
}): Promise<License.ActivationResponse> {
  const response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/activate", {
    method: "POST",
    headers: bearerHeaders(params.tenantApiKey),
    body: JSON.stringify({ ...params.request, licenseKey: params.request.licenseKey.trim() }),
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(response, License.ActivationResponseSchema, "license activate")
}

export type ActivationDeactivationResult = { notified: true } | { notified: false; status: number | null }

export async function deactivateActivationLicense(params: {
  activationServerUrl: string
  tenantApiKey: string
  reason: string
}): Promise<ActivationDeactivationResult> {
  let response: Response
  try {
    response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/deactivate", {
      method: "POST",
      headers: bearerHeaders(params.tenantApiKey),
      body: JSON.stringify({ reason: params.reason } satisfies License.DeactivationRequest),
    })
  } catch {
    return { notified: false, status: null }
  }
  await response.body?.cancel().catch(() => undefined)
  return response.ok ? { notified: true } : { notified: false, status: response.status }
}

export async function selfRegisterActivationTenant(params: {
  activationServerUrl: string
  tenantId: string
  tenantName: string
  registrationToken: string
}): Promise<License.SelfRegisterResponse> {
  const response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/register", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      tenantId: params.tenantId,
      tenantName: params.tenantName,
      registrationToken: params.registrationToken,
    } satisfies License.SelfRegisterRequest),
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(response, License.SelfRegisterResponseSchema, "license register")
}

export async function activateCommunityLicense(params: {
  activationServerUrl: string
  tenantId: string
  tenantName: string
  registrationToken: string
  registrantEmail: string
  adminConsoleIp: string
  adminConsoleUrl?: string | null
  adminConsoleVersion?: string | null
}): Promise<License.CommunityActivateResponse> {
  const response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/activate-community", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      tenantId: params.tenantId,
      tenantName: params.tenantName,
      registrationToken: params.registrationToken,
      registrantEmail: params.registrantEmail,
      adminConsoleIp: params.adminConsoleIp,
      adminConsoleUrl: params.adminConsoleUrl ?? undefined,
      adminConsoleVersion: params.adminConsoleVersion ?? undefined,
    } satisfies License.CommunitySelfRegisterRequest),
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(response, License.CommunityActivateResponseSchema, "community activation")
}

export async function fetchRequestEncryptionKey(
  activationServerUrl: string,
): Promise<License.RequestEncryptionKeyResponse> {
  const response = await fetchActivationServer(activationServerUrl, "/api/v1/license/request-encryption-key", {
    method: "GET",
    headers: ACCEPT_HEADERS,
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(response, License.RequestEncryptionKeyResponseSchema, "request encryption key")
}

export async function submitEnterpriseLicenseRequest(params: {
  activationServerUrl: string
  payload: License.EnterpriseLicenseRequestPayload
}): Promise<License.EnterpriseLicenseRequestSubmitResponse> {
  const encryptionKey = await fetchRequestEncryptionKey(params.activationServerUrl)
  const envelope = await encryptLicenseRequestPayload(encryptionKey.publicKey, encryptionKey.keyId, params.payload)

  const response = await fetchActivationServer(params.activationServerUrl, "/api/v1/license/request-enterprise", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(envelope satisfies License.SubmitEnterpriseLicenseRequest),
  })
  if (!response.ok) {
    return throwActivationHttpError(response)
  }
  return readActivationEnvelope(
    response,
    License.EnterpriseLicenseRequestSubmitResponseSchema,
    "enterprise licence request",
  )
}
