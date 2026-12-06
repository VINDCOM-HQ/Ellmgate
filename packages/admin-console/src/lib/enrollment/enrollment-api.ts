import { consoleFetch } from "#lib/console-fetch.ts"
import { allPages } from "#lib/console-pages.ts"
import { errorCodeOf, errorMessageOf } from "@vindcom/platform-core/http/error-body"
import { z } from "zod"
import { DevicePolicyTelemetry } from "@vindcom/platform-core/schemas/device-policy-telemetry"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"

export class EnrollmentApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string | undefined,
  ) {
    super(message)
    this.name = "EnrollmentApiError"
  }
}

async function failure(response: Response, fallback: string): Promise<EnrollmentApiError> {
  const body: unknown = await response.json().catch(() => null)
  return new EnrollmentApiError(response.status, errorMessageOf(body, fallback), errorCodeOf(body) ?? undefined)
}

async function getData<T>(url: string, schema: z.ZodType<T>, fallback: string): Promise<T> {
  const response = await consoleFetch(url)
  if (!response.ok) throw await failure(response, fallback)
  return z.object({ data: schema }).parse(await response.json()).data
}

async function getPage<T>(url: string, schema: z.ZodType<T>, fallback: string): Promise<T> {
  const response = await consoleFetch(url)
  if (!response.ok) throw await failure(response, fallback)
  return schema.parse(await response.json())
}

async function getAllData<T>(url: string, schema: z.ZodType<T>, fallback: string): Promise<T[]> {
  const response = await allPages(url)
  if (!response.ok) throw await failure(response, fallback)
  return z.object({ data: z.array(schema) }).parse(await response.json()).data
}

async function send<T>(url: string, method: string, body: unknown, schema: z.ZodType<T>, fallback: string): Promise<T> {
  const response = await consoleFetch(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!response.ok) throw await failure(response, fallback)
  return z.object({ data: schema }).parse(await response.json()).data
}

async function remove(url: string, fallback: string): Promise<void> {
  const response = await consoleFetch(url, { method: "DELETE" })
  if (!response.ok) throw await failure(response, fallback)
}

const RevokeResult = z.object({ revoked: z.number().int(), registrationsRevoked: z.number().int() })
const SingleRevokeResult = z.object({ id: z.string(), status: EnrollmentToken.ActivationStatus })
const UserKeyRevokeResult = z.object({ id: z.string(), revoked: z.boolean(), blocked: z.boolean() })
const CapResult = z.object({ id: z.string(), cap: z.number().int().nullable() })

const path = (value: string) => encodeURIComponent(value)

function pageQuery(name: string, value: string, cursor: string | null): string {
  const params = new URLSearchParams({ [name]: value })
  if (cursor) params.set("cursor", cursor)
  return params.toString()
}

export type UserKeyListView = {
  readonly activationId: string
  readonly attestationMaxAgeHours: number
  readonly keys: readonly EnrollmentUserKeyAdmin.UserKeyView[]
  readonly blocks: readonly EnrollmentUserKeyAdmin.BlockView[]
}

async function userKeyListView(activationId: string): Promise<UserKeyListView> {
  const base = `/api/v1/enrollment-activations/${path(activationId)}`
  const fallback = "Could not load the users of this device"
  const [keys, blocks, settings] = await Promise.all([
    getAllData(`${base}/user-keys`, EnrollmentUserKeyAdmin.UserKeyView, fallback),
    getAllData(`${base}/user-key-blocks`, EnrollmentUserKeyAdmin.BlockView, fallback),
    getData("/api/v1/user-key-settings", EnrollmentUserKeyAdmin.Settings, fallback),
  ])
  return { activationId, attestationMaxAgeHours: settings.attestationMaxAgeHours, keys, blocks }
}

export type ActivationFilters = {
  readonly tokenId?: string
  readonly status?: EnrollmentToken.ActivationStatus
}

export const EnrollmentApi = {
  deploymentIdentity: () =>
    getData("/api/v1/enrollment-deployment", EnrollmentToken.DeploymentIdentity, "Could not load the deployment ID"),
  listTokens: () => getAllData("/api/v1/enrollments", EnrollmentToken.Info, "Could not load enrolment tokens"),
  createToken: (request: EnrollmentToken.Create) =>
    send("/api/v1/enrollments", "POST", request, EnrollmentToken.Created, "Could not create the token"),
  revokeToken: (id: string) =>
    send(
      `/api/v1/enrollments/${path(id)}/revocation`,
      "POST",
      undefined,
      EnrollmentToken.Info,
      "Could not revoke the token",
    ),
  deleteToken: (id: string) => remove(`/api/v1/enrollments/${path(id)}`, "Could not delete the token"),
  listActivations: (filters: ActivationFilters) => {
    const params = new URLSearchParams()
    if (filters.tokenId) params.set("tokenId", filters.tokenId)
    if (filters.status) params.set("status", filters.status)
    const query = params.size > 0 ? `?${params.toString()}` : ""
    return getData(
      `/api/v1/enrollment-activations${query}`,
      z.array(EnrollmentToken.Activation),
      "Could not load devices",
    )
  },
  revokeActivation: (id: string) =>
    send(
      `/api/v1/enrollment-activations/${encodeURIComponent(id)}/revocation`,
      "POST",
      undefined,
      SingleRevokeResult,
      "Could not revoke the device",
    ),
  revokeMany: (selection: EnrollmentToken.RevokeSelection) =>
    send("/api/v1/enrollment-activation-revocations", "POST", selection, RevokeResult, "Could not revoke the devices"),
  listUserKeys: (activationId: string) => userKeyListView(activationId),
  revokeUserKey: (userKeyId: string, block: boolean) =>
    send(
      `/api/v1/user-keys/${path(userKeyId)}/revocation`,
      "POST",
      { block },
      UserKeyRevokeResult,
      "Could not revoke the user key",
    ),
  clearUserKeyBlock: (activationId: string, userId: string) =>
    remove(
      `/api/v1/enrollment-activations/${path(activationId)}/user-key-blocks/${path(userId)}`,
      "Could not allow the user again",
    ),
  userKeySettings: () =>
    getData(
      "/api/v1/user-key-settings",
      EnrollmentUserKeyAdmin.Settings,
      "Could not load the device requirement settings",
    ),
  updateUserKeySettings: (update: EnrollmentUserKeyAdmin.SettingsUpdate) =>
    send(
      "/api/v1/user-key-settings",
      "PATCH",
      update,
      EnrollmentUserKeyAdmin.Settings,
      "Could not change the device requirement",
    ),
  enrolledDeviceReadiness: () =>
    getData(
      "/api/v1/enrolled-device-readiness",
      EnrollmentUserKeyAdmin.Readiness,
      "Could not load the enrolled device readiness",
    ),
  adoptionReport: () =>
    getData("/api/v1/enrollment-adoption", EnrollmentAdoption.Report, "Could not load the fleet adoption report"),
  adoptionDevices: (state: EnrollmentToken.AttestationState, cursor: string | null) =>
    getPage(
      `/api/v1/enrollment-adoption/devices?${pageQuery("state", state, cursor)}`,
      EnrollmentAdoption.DevicePage,
      "Could not load the devices",
    ),
  adoptionUsers: (tier: EnrollmentAdoption.UserTier, cursor: string | null) =>
    getPage(
      `/api/v1/enrollment-adoption/users?${pageQuery("tier", tier, cursor)}`,
      EnrollmentAdoption.UserPage,
      "Could not load the users",
    ),
  devicePolicyTelemetry: (window: DevicePolicyTelemetry.Window) =>
    getData(
      `/api/v1/enrollment-adoption/device-policy?${new URLSearchParams({ window }).toString()}`,
      DevicePolicyTelemetry.Report,
      "Could not load the device policy telemetry",
    ),
  setUserKeyCap: (activationId: string, cap: number | null) =>
    send(
      `/api/v1/enrollment-activations/${path(activationId)}/user-key-cap`,
      "PATCH",
      { cap },
      CapResult,
      "Could not change the user limit",
    ),
}
