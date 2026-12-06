import { describe, expect, test } from "bun:test"
import { mcpDiscoveryRequeueReason, type McpDiscoveryRequeueState } from "./mcp-discovery-requeue"

function state(overrides: Partial<McpDiscoveryRequeueState> = {}): McpDiscoveryRequeueState {
  return {
    type: "remote",
    url: "https://mcp.acme.example/mcp",
    slug: "acme",
    credentialMode: "tenant_shared",
    enabled: true,
    approvalState: "approved",
    connectTimeoutMs: 30_000,
    headers: { "X-Api-Version": "2026-01-01" },
    ...overrides,
  }
}

describe("mcp-discovery-requeue — a new server is listed without anybody pressing a button", () => {
  test("creating a discoverable server queues a run", () => {
    expect(
      mcpDiscoveryRequeueReason({ before: null, after: state(), credentialTouched: false, hasSyncedCatalogue: false }),
    ).toBe("created")
  })

  test("creating an unauthenticated server queues a run", () => {
    const after = state({ credentialMode: "none", headers: {} })
    expect(
      mcpDiscoveryRequeueReason({ before: null, after, credentialTouched: false, hasSyncedCatalogue: false }),
    ).toBe("created")
  })

  test("creating a per-user OAuth server queues nothing, because the console cannot succeed", () => {
    const after = state({ credentialMode: "per_user_oauth" })
    expect(
      mcpDiscoveryRequeueReason({ before: null, after, credentialTouched: false, hasSyncedCatalogue: false }),
    ).toBeNull()
  })

  test("creating a disabled server queues nothing", () => {
    const after = state({ enabled: false })
    expect(
      mcpDiscoveryRequeueReason({ before: null, after, credentialTouched: false, hasSyncedCatalogue: false }),
    ).toBeNull()
  })

  test("creating a server that is not an HTTPS remote queues nothing", () => {
    for (const after of [
      state({ url: null }),
      state({ url: "http://mcp.acme.example/mcp" }),
      state({ type: "local" }),
      state({ slug: "" }),
    ]) {
      expect(
        mcpDiscoveryRequeueReason({ before: null, after, credentialTouched: false, hasSyncedCatalogue: false }),
      ).toBeNull()
    }
  })

  test("creating a suspended or archived server queues nothing", () => {
    for (const approvalState of ["suspended", "archived", "draft"]) {
      expect(
        mcpDiscoveryRequeueReason({
          before: null,
          after: state({ approvalState }),
          credentialTouched: false,
          hasSyncedCatalogue: false,
        }),
      ).toBeNull()
    }
  })
})

describe("mcp-discovery-requeue — only a change that can change the answer queues a run", () => {
  test("an edit that changes nothing relevant queues nothing", () => {
    const before = state()
    expect(
      mcpDiscoveryRequeueReason({ before, after: state(), credentialTouched: false, hasSyncedCatalogue: true }),
    ).toBeNull()
  })

  test("a rename or description edit queues nothing, because the upstream catalogue cannot have moved", () => {
    const before = state()
    expect(
      mcpDiscoveryRequeueReason({ before, after: state(), credentialTouched: false, hasSyncedCatalogue: true }),
    ).toBeNull()
  })

  test("changing the endpoint queues a run", () => {
    const before = state()
    const after = state({ url: "https://mcp.acme.example/v2/mcp" })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBe(
      "connection_changed",
    )
  })

  test("changing the credential mode to one the console can use queues a run", () => {
    const before = state({ credentialMode: "per_user_oauth" })
    const after = state({ credentialMode: "tenant_shared" })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBe(
      "connection_changed",
    )
  })

  test("replacing or clearing the shared credential queues a run", () => {
    const before = state()
    expect(
      mcpDiscoveryRequeueReason({ before, after: state(), credentialTouched: true, hasSyncedCatalogue: true }),
    ).toBe("connection_changed")
  })

  test("changing a request header queues a run", () => {
    const before = state()
    const after = state({ headers: { "X-Api-Version": "2026-09-01" } })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBe(
      "connection_changed",
    )
  })

  test("adding or removing a request header queues a run", () => {
    const before = state()
    expect(
      mcpDiscoveryRequeueReason({
        before,
        after: state({ headers: {} }),
        credentialTouched: false,
        hasSyncedCatalogue: true,
      }),
    ).toBe("connection_changed")
    expect(
      mcpDiscoveryRequeueReason({
        before,
        after: state({ headers: { "X-Api-Version": "2026-01-01", "X-Extra": "1" } }),
        credentialTouched: false,
        hasSyncedCatalogue: true,
      }),
    ).toBe("connection_changed")
  })

  test("header comparison does not depend on key order", () => {
    const before = state({ headers: { a: "1", b: "2" } })
    const after = state({ headers: { b: "2", a: "1" } })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBeNull()
  })

  test("changing the slug queues a run, because every wire name is reminted", () => {
    const before = state()
    const after = state({ slug: "acme-prod" })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBe(
      "connection_changed",
    )
  })

  test("changing the connect timeout queues a run, because it is why the last run timed out", () => {
    const before = state()
    const after = state({ connectTimeoutMs: 60_000 })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBe(
      "connection_changed",
    )
  })
})

describe("mcp-discovery-requeue — enabling a server", () => {
  test("enabling a server that has never been listed queues a run", () => {
    const before = state({ enabled: false })
    const after = state({ enabled: true })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: false })).toBe(
      "newly_eligible",
    )
  })

  test("enabling a server that already has a listing queues nothing, so a toggle is not an outbound call", () => {
    const before = state({ enabled: false })
    const after = state({ enabled: true })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: true })).toBeNull()
  })

  test("approving a suspended server that has never been listed queues a run", () => {
    const before = state({ approvalState: "suspended" })
    const after = state({ approvalState: "approved" })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: false })).toBe(
      "newly_eligible",
    )
  })

  test("disabling a server queues nothing", () => {
    const before = state({ enabled: true })
    const after = state({ enabled: false })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: false, hasSyncedCatalogue: false })).toBeNull()
  })

  test("a connection change on a still-undiscoverable server queues nothing", () => {
    const before = state({ credentialMode: "per_user_oauth", url: "https://one.example/mcp" })
    const after = state({ credentialMode: "per_user_oauth", url: "https://two.example/mcp" })
    expect(mcpDiscoveryRequeueReason({ before, after, credentialTouched: true, hasSyncedCatalogue: false })).toBeNull()
  })
})
