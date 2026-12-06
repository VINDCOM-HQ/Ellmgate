import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fakeTrustEnv, serveMarker } from "./launch"
import { LEGACY_CONTAINERS, LEGACY_PORTS } from "./ports"
import { fakeMcpSecret, freshState, layoutFor, loadState } from "./state"
import { findLeaks, principalNeedles, scrub, stateNeedles } from "../runner/leaks"
import { principalPassword } from "../console/principals"

const dirs: ScratchDir[] = []

function scratch(): string {
  const dir = createScratchDirSync("cc-layout")
  dirs.push(dir)
  return dir.path
}

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

describe("stack state layout", () => {
  it("reads a state file written before ports and containers were allocated per folder", () => {
    const dir = scratch()
    const fresh = freshState({})
    const legacyPorts = {
      console: 5310,
      gateway: 5311,
      upstream: 5312,
      relay: 5313,
      activation: 5314,
      metrics: 5315,
      engine: 5316,
      postgres: 55440,
      redis: 56390,
    }
    const legacy = {
      version: 1,
      ports: legacyPorts,
      secrets: fresh.secrets,
      external: fresh.external,
      processes: { console: { pid: 4242, marker: "--port 5310 --strictPort" } },
      gatewayCell: "community",
      gatewayEnvKey: "community:[]",
      serveHash: "abc",
    }
    writeFileSync(join(dir, "state.json"), JSON.stringify(legacy))
    const loaded = loadState(dir)
    expect(loaded?.ports).toEqual(LEGACY_PORTS)
    expect(loaded?.containers).toEqual(LEGACY_CONTAINERS)
    expect(loaded?.consoleTrustsFakes).toBe(false)
    expect(loaded?.processes.console?.pid).toBe(4242)
  })

  it("gives a separate state folder its own ports and container names", async () => {
    const dir = scratch()
    const layout = await layoutFor(dir, { CONFORMANCE_STATE_DIR: dir }, async () => true)
    expect(layout.ports.console).toBeGreaterThanOrEqual(20_000)
    expect(layout.containers.postgres).not.toBe(LEGACY_CONTAINERS.postgres)
    const state = freshState({}, layout)
    expect(state.ports).toEqual(layout.ports)
    expect(state.containers).toEqual(layout.containers)
  })

  it("marks each fake server process with its port so two stacks never claim each other's process", () => {
    expect(serveMarker("upstream", 20_002)).toBe("serve.ts upstream --port 20002")
    expect(serveMarker("upstream", 20_002)).not.toBe(serveMarker("upstream", 20_018))
  })

  it("lets the console reach loopback HTTPS fakes only when a case asks for the MCP fake", () => {
    expect(fakeTrustEnv(null)).toEqual({})
    expect(fakeTrustEnv({ caFile: "C:\\ca.pem" })).toEqual({
      ENTERPRISE_SSRF_ALLOWLIST_HOSTS: "127.0.0.1",
      NODE_EXTRA_CA_CERTS: "C:\\ca.pem",
    })
  })
})

describe("new harness secrets", () => {
  it("scrubs and scans the fake MCP secret and every principal password", () => {
    const dir = scratch()
    const state = freshState({})
    const cases = [{ id: "case.a", principals: { viewer: {} } }]
    const needles = [...stateNeedles(state), ...principalNeedles(state, cases)]
    const password = principalPassword(state.secrets.controlToken, "case.a", "viewer", "final")
    const temporary = principalPassword(state.secrets.controlToken, "case.a", "viewer", "temporary")
    expect(scrub(`${fakeMcpSecret(state)} ${password} ${temporary}`, needles)).not.toContain(password)
    expect(scrub(fakeMcpSecret(state), needles)).toBe("<redacted: the fake MCP server secret>")
    writeFileSync(join(dir, "report.json"), `{"note":"${temporary}"}`)
    expect(findLeaks([join(dir, "report.json")], needles).map((leak) => leak.label)).toEqual([
      "the temporary password of principal viewer in case.a",
    ])
    expect(principalNeedles(null, cases)).toEqual([])
  })
})
