import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const componentDir = dirname(fileURLToPath(import.meta.url))

const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"]

function read(component: string): string {
  return readFileSync(join(componentDir, component), "utf8")
}

function isMutating(call: string): boolean {
  return MUTATING_METHODS.some((method) => call.includes(`method: "${method}"`))
}

function mutatingFetchCalls(source: string): string[] {
  return source
    .split("consoleFetch(")
    .slice(1)
    .map((tail) => tail.slice(0, tail.indexOf("})") + 2))
    .filter(isMutating)
}

const access = read("McpServerAccess.svelte")
const list = read("McpServerList.svelte")

describe("MCP tools and access surface — regression locks", () => {
  it("sends every mutating request through consoleFetch, which adds the CSRF token", () => {
    const calls = mutatingFetchCalls(access)
    expect(calls.length).toBeGreaterThanOrEqual(4)
    for (const call of calls) expect(call).toContain("jsonHeaders()")
    expect(access).not.toContain("x-csrf-token")
  })

  it("reaches only the governance endpoints that already exist, never a new one", () => {
    const urls = access.match(/`\/api\/v1\/[^`]*`|"\/api\/v1\/[^"]*"/g) ?? []
    const paths = urls.map((url) => url.replace(/[`"]/g, "").split("?")[0])
    for (const path of paths) {
      if (path === "/api/v1/mcp-servers/${encodeURIComponent(serverId)}") continue
      expect(path).toMatch(
        /^\/api\/v1\/(mcp-grants|users|personas|integration-access-keys|mcp-servers\/\$\{(serverId|target\.id)\}\/(tools|discovery|simulations)(\/\$\{tool\.id\}\/approval|\/bulk)?)$/,
      )
    }
  })

  it("asks before anything destructive, through the console dialog and never a browser one", () => {
    expect(access).toContain("confirmDialog(")
    expect(access).not.toMatch(/window\.(confirm|alert|prompt)\(/)
    expect(access).not.toMatch(/[^.]\bconfirm\(/)
    expect(access).not.toMatch(/\balert\(/)
  })

  it("confirms before withdrawing a server from everyone and before blocking a tool", () => {
    const save = access.slice(access.indexOf("async function saveAccess"), access.indexOf("async function decideTool"))
    expect(save).toContain("confirmDialog(")
    const decide = access.slice(
      access.indexOf("async function decideTool"),
      access.indexOf("async function acceptAllDrift"),
    )
    expect(decide).toContain("confirmDialog(")
    const bulk = access.slice(
      access.indexOf("async function acceptAllDrift"),
      access.indexOf("async function runSimulation"),
    )
    expect(bulk).toContain("confirmDialog(")
  })

  it("approves a definition only by the hash it displayed, never by a blanket approval", () => {
    expect(access).toContain("definitionHash: tool.definitionHash")
    expect(access).not.toMatch(/state: "approved", definitionHash: undefined/)
  })

  it("never relays an upstream or server error string to the operator", () => {
    expect(access).not.toMatch(/body\.error/)
    expect(access).not.toMatch(/addToast\((body|data)\./)
  })

  it("uses semantic tokens rather than raw colour values", () => {
    expect(access).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(access).not.toMatch(/\b(rgb|hsl)a?\(/)
  })

  it("keeps the copy and the state derivation in a testable module rather than in markup", () => {
    expect(access).toContain('from "./mcp-tool-access"')
    expect(access).not.toMatch(/approvalState === "drifted" \? "/)
  })

  it("gives every configured server a way into the surface, which is what the gate was missing", () => {
    expect(list).toContain("onOpenAccess(server)")
    expect(list).toContain("Tools and access")
  })
})
