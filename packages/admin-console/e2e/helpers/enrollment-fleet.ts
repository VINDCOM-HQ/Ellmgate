import type { Page, Route } from "@playwright/test"
import { EnrollmentAdoption } from "@vindcom/platform-core/schemas/enrollment-adoption"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"

export const ATTESTED_HOST = "WS-ATTESTED-01"
export const CLONE_HOST = "WS-CLONE-02"
export const ADA = "Ada Lovelace"
export const GRACE = "Grace Hopper"
export const DEFAULT_CAP = 25

const TOKEN_ID = "0b7e7c8e-1d2f-4a3b-9c4d-5e6f7a8b9c0d"
const ATTESTED_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
const CLONE_ID = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e"
const ADA_ID = "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f"
const GRACE_ID = "4d5e6f7a-8b9c-4d0e-9f2a-3b4c5d6e7f8a"
const ADA_KEY = "5e6f7a8b-9c0d-4e1f-8a3b-4c5d6e7f8a9b"
const GRACE_KEY = "6f7a8b9c-0d1e-4f2a-9b4c-5d6e7f8a9b0c"
const EVICTED_KEY = "7a8b9c0d-1e2f-4a3b-8c5d-6e7f8a9b0c1d"
const CLONE_KEYS = ["8b9c0d1e-2f3a-4b4c-9d6e-7f8a9b0c1d2e", "9c0d1e2f-3a4b-4c5d-8e7f-8a9b0c1d2e3f"]

export type Recorded = { readonly method: string; readonly path: string; readonly body: unknown }

export type FleetState = {
  activations: EnrollmentToken.Activation[]
  keys: Record<string, EnrollmentUserKeyAdmin.UserKeyView[]>
  blocks: Record<string, EnrollmentUserKeyAdmin.BlockView[]>
  readonly requests: Recorded[]
}

const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
const thumbprint = (seed: string): string => seed.repeat(43).slice(0, 43)

function activation(
  id: string,
  host: string,
  overrides: Partial<EnrollmentToken.Activation>,
): EnrollmentToken.Activation {
  return EnrollmentToken.Activation.parse({
    id,
    tokenId: TOKEN_ID,
    tokenLabel: "Windows fleet",
    status: "active",
    deviceKeyThumbprint: thumbprint(host.slice(-1)),
    reportedHostname: host,
    reportedPlatform: "windows",
    reportedArch: "x64",
    reportedAgentVersion: "1.4.0",
    createdAt: hoursAgo(240),
    lastHeartbeatAt: hoursAgo(1),
    revokedAt: null,
    unenrolledAt: null,
    makProtection: "tpm",
    makRegisteredAt: hoursAgo(240),
    scope: "machine",
    userKeyCount: 0,
    userKeyCap: DEFAULT_CAP,
    userKeyCapOverride: null,
    possibleClone: false,
    ...overrides,
  })
}

function key(
  id: string,
  activationId: string,
  user: { id: string; name: string } | null,
  overrides: Partial<EnrollmentUserKeyAdmin.UserKeyView>,
): EnrollmentUserKeyAdmin.UserKeyView {
  return EnrollmentUserKeyAdmin.UserKeyView.parse({
    id,
    activationId,
    userId: user?.id ?? null,
    userEmail: user ? `${user.name.split(" ")[0]?.toLowerCase()}@example.test` : null,
    userDisplayName: user?.name ?? null,
    binding: "machine_attested",
    status: "active",
    statusReason: null,
    keyThumbprint: thumbprint(id.slice(0, 1)),
    attestedAt: hoursAgo(2),
    lastSeenAt: hoursAgo(1),
    createdAt: hoursAgo(48),
    closedAt: null,
    platform: "windows",
    agentVersion: "1.4.0",
    ...overrides,
  })
}

export function initialFleet(): FleetState {
  const ada = { id: ADA_ID, name: ADA }
  const grace = { id: GRACE_ID, name: GRACE }
  return {
    activations: [
      activation(ATTESTED_ID, ATTESTED_HOST, { userKeyCount: 2 }),
      activation(CLONE_ID, CLONE_HOST, {
        makProtection: "software",
        userKeyCount: 2,
        userKeyCap: 2,
        userKeyCapOverride: 2,
        possibleClone: true,
      }),
    ],
    keys: {
      [ATTESTED_ID]: [
        key(ADA_KEY, ATTESTED_ID, ada, {}),
        key(GRACE_KEY, ATTESTED_ID, grace, { binding: "asserted", attestedAt: null, platform: "linux" }),
        key(EVICTED_KEY, ATTESTED_ID, grace, {
          status: "revoked",
          statusReason: "cap_evicted",
          closedAt: hoursAgo(30),
        }),
      ],
      [CLONE_ID]: CLONE_KEYS.map((id, index) =>
        key(id, CLONE_ID, index === 0 ? ada : grace, { attestedAt: hoursAgo(30) }),
      ),
    },
    blocks: { [ATTESTED_ID]: [], [CLONE_ID]: [] },
    requests: [],
  }
}

function share(count: number, total: number): EnrollmentAdoption.Share {
  return { count, share: total === 0 ? 0 : count / total, percent: total === 0 ? 0 : (count * 100) / total }
}

export const ADOPTION: EnrollmentAdoption.Report = EnrollmentAdoption.Report.parse({
  generatedAt: new Date().toISOString(),
  windowDays: 7,
  attestationMaxAgeHours: 24,
  devices: {
    total: 4,
    states: {
      attestedTpm: share(1, 4),
      attestedSoftware: share(1, 4),
      attestable: share(1, 4),
      nonWindows: share(1, 4),
      userEnrolled: share(0, 4),
    },
  },
  userKeys: {
    total: 5,
    admitted: share(3, 5),
    byBindingPlatform: [
      { binding: "machine_attested", platform: "windows", admitted: 3, ...share(3, 5) },
      { binding: "asserted", platform: "linux", admitted: 0, ...share(2, 5) },
    ],
  },
  proofLess: { total: 2, byAgentVersion: [{ agentVersion: "1.2.0", ...share(2, 2) }], otherVersions: share(0, 2) },
})

export const ATTESTABLE_HOST = "WS-LEGACY-07"
export const REFUSED_USER = "Grace Example"

const ATTESTABLE_PAGE = EnrollmentAdoption.DevicePage.parse({
  data: [
    activation("ac0d1e2f-3a4b-4c5d-8e6f-7a8b9c0d1e2f", ATTESTABLE_HOST, { makProtection: null, makRegisteredAt: null }),
  ],
  nextCursor: null,
})

const REFUSED_PAGE = EnrollmentAdoption.UserPage.parse({
  data: [
    {
      userId: "bd1e2f3a-4b5c-4d6e-9f7a-8b9c0d1e2f3a",
      email: "grace@example.test",
      displayName: REFUSED_USER,
      deviceSessions: { attestedFresh: 1, attestedStale: 0, asserted: 2, userEnrollment: 0, proofLess: 0 },
    },
  ],
  nextCursor: null,
})

const DEPLOYMENT = EnrollmentToken.DeploymentIdentity.parse({
  deploymentId: "ce2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b",
  consoleUrl: null,
  signingKey: { kid: "k1_AAAAAAAAAAAAAAAA", publicKey: "B".repeat(43) },
  pinnedKey: `k1_AAAAAAAAAAAAAAAA:${"B".repeat(43)}`,
  deploymentFingerprint: "0123456789abcdef0123456789abcdef",
})

const SETTINGS = EnrollmentUserKeyAdmin.Settings.parse({
  requireEnrolledDeviceMode: "off",
  exemptBrowserClients: [],
  enterpriseWebui: "not_configured",
  userKeyCapDefault: DEFAULT_CAP,
  userKeyDormantDays: 90,
  attestationMaxAgeHours: 24,
})

function json(route: Route, data: unknown): Promise<void> {
  return route.fulfill({ json: { data } })
}

function listPage(route: Route, data: readonly unknown[]): Promise<void> {
  return route.fulfill({ json: { data, nextCursor: null } })
}

function revoke(state: FleetState, userKeyId: string, block: boolean) {
  for (const [activationId, list] of Object.entries(state.keys)) {
    const target = list.find((entry) => entry.id === userKeyId)
    if (!target) continue
    state.keys[activationId] = list.map((entry) =>
      entry.id === userKeyId
        ? { ...entry, status: "revoked", statusReason: "admin", closedAt: new Date().toISOString() }
        : entry,
    )
    if (block && target.userId) {
      const blockView = EnrollmentUserKeyAdmin.BlockView.parse({
        activationId,
        userId: target.userId,
        userEmail: target.userEmail,
        userDisplayName: target.userDisplayName,
        blockedAt: new Date().toISOString(),
        sourceUserKeyId: userKeyId,
      })
      state.blocks[activationId] = [...(state.blocks[activationId] ?? []), blockView]
    }
    state.activations = state.activations.map((entry) =>
      entry.id === activationId ? { ...entry, userKeyCount: Math.max(0, entry.userKeyCount - 1) } : entry,
    )
    return { id: userKeyId, revoked: true, blocked: block, activationId }
  }
  return null
}

const FLEET_ROUTES: ReadonlyArray<readonly [string, string]> = [
  ["/api/v1/enrollments", ""],
  ["/api/v1/enrollment-activation-revocations", "/activation-revocations"],
  ["/api/v1/enrollment-activations", "/activations"],
  ["/api/v1/enrollment-adoption", "/adoption"],
  ["/api/v1/enrollment-deployment", "/deployment"],
  ["/api/v1/enrolled-device-readiness", "/enrolled-device-readiness"],
  ["/api/v1/user-key-revocations", "/user-key-revocations"],
  ["/api/v1/user-key-settings", "/user-key-settings"],
  ["/api/v1/user-keys", "/user-keys"],
]

function fleetPath(pathname: string): string | null {
  for (const [prefix, local] of FLEET_ROUTES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return `${local}${pathname.slice(prefix.length)}`
  }
  return null
}

async function handle(state: FleetState, route: Route): Promise<void> {
  const request = route.request()
  const url = new URL(request.url())
  const method = request.method()
  const path = fleetPath(url.pathname) ?? ""
  const body = request.postData() ? (request.postDataJSON() as unknown) : null
  if (method !== "GET") state.requests.push({ method, path, body })
  const segments = path.split("/").filter(Boolean)
  if (method === "GET" && path === "") return json(route, [])
  if (method === "GET" && path === "/deployment") return json(route, DEPLOYMENT)
  if (method === "GET" && path === "/activations") return json(route, state.activations)
  if (method === "GET" && path === "/adoption") return json(route, ADOPTION)
  if (method === "GET" && path === "/adoption/devices") return route.fulfill({ json: ATTESTABLE_PAGE })
  if (method === "GET" && path === "/adoption/users") return route.fulfill({ json: REFUSED_PAGE })
  if (method === "GET" && path === "/user-key-settings") return json(route, SETTINGS)
  if (segments[0] === "activations" && segments[2] === "user-keys" && method === "GET") {
    return listPage(route, state.keys[segments[1] ?? ""] ?? [])
  }
  if (segments[0] === "activations" && segments[2] === "user-key-blocks" && method === "GET") {
    return listPage(route, state.blocks[segments[1] ?? ""] ?? [])
  }
  if (segments[0] === "user-keys" && segments[2] === "revocation" && method === "POST") {
    const parsed = EnrollmentUserKeyAdmin.RevokeKey.parse(body ?? {})
    const result = revoke(state, segments[1] ?? "", parsed.block)
    return result ? json(route, result) : route.fulfill({ status: 404, json: { error: "User key not found" } })
  }
  if (segments[0] === "activations" && segments[2] === "user-key-blocks" && method === "DELETE") {
    const activationId = segments[1] ?? ""
    const before = state.blocks[activationId] ?? []
    state.blocks[activationId] = before.filter((entry) => entry.userId !== segments[3])
    return json(route, { cleared: before.length !== state.blocks[activationId]?.length })
  }
  if (segments[0] === "activations" && segments[2] === "user-key-cap" && method === "PATCH") {
    const { cap } = EnrollmentUserKeyAdmin.CapOverride.parse(body ?? {})
    const activationId = segments[1] ?? ""
    state.activations = state.activations.map((entry) =>
      entry.id === activationId ? { ...entry, userKeyCapOverride: cap, userKeyCap: cap ?? DEFAULT_CAP } : entry,
    )
    return json(route, { id: activationId, cap })
  }
  return route.fulfill({ status: 404, json: { error: "Not mocked" } })
}

export async function mockFleet(page: Page, state: FleetState): Promise<void> {
  await page.route(
    (url) => fleetPath(url.pathname) !== null,
    (route) => handle(state, route),
  )
}
