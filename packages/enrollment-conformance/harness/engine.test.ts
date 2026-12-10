import { afterEach, describe, expect, it } from "bun:test"
import { join } from "node:path"
import { Engine } from "./engine"

const servers: { stop: (force?: boolean) => void }[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

const WORK = process.platform === "win32" ? "C:\\work\\conformance" : "/tmp/work/conformance"

describe("Engine.profileEnvironment", () => {
  const base = {
    root: join(WORK, "profiles", "a"),
    workDir: WORK,
    consoleUrl: "http://127.0.0.1:5173",
    gatewayUrl: "http://127.0.0.1:18788",
    password: "p".repeat(32),
  }

  it("isolates every user data location and the storage keys inside the profile", () => {
    const linux = Engine.profileEnvironment({ ...base, platform: "linux" })
    expect(linux.HOME).toBe(join(base.root, "home"))
    expect(linux.XDG_DATA_HOME).toBe(join(base.root, "data"))
    expect(linux.XDG_CONFIG_HOME).toBe(join(base.root, "config"))
    expect(linux.ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR).toBe(join(base.root, "keys"))
    expect(linux.ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE).toBe("1")
    const windows = Engine.profileEnvironment({ ...base, platform: "win32" })
    expect(windows.LOCALAPPDATA).toBe(join(base.root, "localappdata"))
    expect(windows.APPDATA).toBe(join(base.root, "appdata"))
    expect(windows.USERPROFILE).toBe(join(base.root, "home"))
  })

  it("gives the engine the profile home as its only storage root override", () => {
    expect(Engine.profileEnvironment({ ...base, platform: "linux" }).ELLMGATE_TEST_HOME).toBe(join(base.root, "home"))
    expect(Engine.profileEnvironment({ ...base, platform: "win32" }).ELLMGATE_TEST_HOME).toBe(join(base.root, "home"))
  })

  it("lets the debug engine treat the harness as the administrator who enrols the device", () => {
    expect(Engine.profileEnvironment({ ...base, platform: "linux" }).ELLMGATE_TEST_ASSUME_ADMINISTRATOR).toBe("1")
  })

  it("points the engine at the console and the recording proxy and sets the local password", () => {
    const env = Engine.profileEnvironment({ ...base, platform: "linux" })
    expect(env.ELLMGATE_ADMIN_CONSOLE_URL).toBe(base.consoleUrl)
    expect(env.ELLMGATE_GATEWAY_URL).toBe(base.gatewayUrl)
    expect(env.ELLMGATE_SERVER_PASSWORD).toBe(base.password)
    expect(env.NODE_ENV).toBe("test")
  })

  it("refuses a profile outside the work directory or a work directory at a drive root", () => {
    expect(() =>
      Engine.profileEnvironment({ ...base, root: join(WORK, "..", "elsewhere"), platform: "linux" }),
    ).toThrow(/inside/)
    expect(() =>
      Engine.profileEnvironment({
        ...base,
        workDir: process.platform === "win32" ? "C:\\" : "/",
        root: join(WORK, "x"),
        platform: "linux",
      }),
    ).toThrow(/root/)
  })
})

describe("Engine.authorization", () => {
  it("uses Basic auth with the default engine user name", () => {
    expect(Engine.authorization("secret")).toBe(`Basic ${Buffer.from("ellmgate:secret").toString("base64")}`)
  })
})

describe("Engine client against a stand-in engine", () => {
  function standIn() {
    const seen: {
      method: string
      path: string
      auth: string | null
      origin: string | null
      client: string | null
      body: string
    }[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url)
        seen.push({
          method: request.method,
          path: url.pathname,
          auth: request.headers.get("authorization"),
          origin: request.headers.get("origin"),
          client: request.headers.get("x-ellmgate-client"),
          body: await request.text(),
        })
        if (url.pathname === "/api/v1/device-enrollment" && request.method === "GET") {
          return Response.json({
            data: { state: "enrolled", source: "mdm", userKey: { state: "active", binding: "asserted" } },
          })
        }
        if (url.pathname.startsWith("/api/v1/device-enrollment/authorizations/") && request.method === "POST") {
          return Response.json(
            { error: { code: "fingerprint_mismatch", message: "The fingerprint does not match.", status: 409 } },
            { status: 409 },
          )
        }
        if (url.pathname === "/api/v1/sign-in" && request.method === "DELETE")
          return new Response(null, { status: 204 })
        if (url.pathname === "/api/v1/sign-in") return Response.json({ data: { signedIn: true } })
        if (url.pathname.startsWith("/api/v1/mcp-servers/")) {
          return Response.json(
            { error: { code: "mcp_server_unknown", message: "Unknown MCP server.", status: 404 } },
            { status: 404 },
          )
        }
        return new Response("no", { status: 404 })
      },
    })
    servers.push(server)
    return { client: Engine.client(`http://127.0.0.1:${server.port}`, "pw"), seen }
  }

  it("reads and strictly parses the enrolment status", async () => {
    const { client } = standIn()
    const status = await client.status()
    expect(status.userKey).toEqual({ state: "active", binding: "asserted" })
  })

  it("signs in with the bearer only and never sends an Origin header", async () => {
    const { client, seen } = standIn()
    expect((await client.signIn("bearer-token")).status).toBe(200)
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ bearer: "bearer-token" })
    expect(seen[0]?.origin).toBeNull()
    expect(seen[0]?.auth).toBe(Engine.authorization("pw"))
    expect(seen[0]?.path).toBe("/api/v1/sign-in")
  })

  it("sends the v1 client handshake on every call", async () => {
    const { client, seen } = standIn()
    await client.status()
    await client.signOut()
    await client.unenrol()
    expect(seen.map((request) => request.client)).toEqual([
      "tui/0.1.0+conformance; api=1; rev=1",
      "tui/0.1.0+conformance; api=1; rev=1",
      "tui/0.1.0+conformance; api=1; rev=1",
    ])
    expect(seen[1]).toMatchObject({ method: "DELETE", path: "/api/v1/sign-in" })
    expect(seen[2]).toMatchObject({ method: "DELETE", path: "/api/v1/device-enrollment/credential" })
  })

  it("reads a refusal code only from the v1 error envelope", async () => {
    const { client } = standIn()
    const refused = await client.confirm("p1", "f".repeat(32))
    expect(Engine.refusalCode(refused)).toBe("fingerprint_mismatch")
    expect(Engine.refusalCode({ status: 409, body: { code: "fingerprint_mismatch" } })).toBeUndefined()
    expect(
      Engine.refusalCode({ status: 400, body: { error: { code: "fingerprint_mismatch", message: "x", status: 409 } } }),
    ).toBeUndefined()
  })

  it("probes the gateway through the engine's MCP credential route", async () => {
    const { client, seen } = standIn()
    await client.probeGateway()
    expect(seen[0]).toMatchObject({ method: "DELETE", path: "/api/v1/mcp-servers/conformance-probe/credential" })
  })
})
