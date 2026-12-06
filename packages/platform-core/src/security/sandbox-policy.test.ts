import { describe, expect, it } from "bun:test"
import { SandboxPolicy } from "./sandbox-policy"

const specOff: SandboxPolicy.Spec = { mode: "off", allowNetwork: true, allowHosts: [], allowPaths: [] }
const specWorkspace: SandboxPolicy.Spec = {
  mode: "workspace",
  allowNetwork: true,
  allowHosts: [],
  allowPaths: [],
}
const specStrict: SandboxPolicy.Spec = { mode: "strict", allowNetwork: false, allowHosts: [], allowPaths: [] }

function entry(scope: SandboxPolicy.Scope, scopeId: string, spec: SandboxPolicy.Spec): SandboxPolicy.Entry {
  return { scope: scope as Exclude<SandboxPolicy.Scope, "local">, scopeId, spec }
}

describe("SandboxPolicy.resolve", () => {
  it("returns `off` with no admin policy and no local preference", () => {
    const result = SandboxPolicy.resolve({ groupIds: [], userId: "u1", entries: [] })
    expect(result.spec.mode).toBe("off")
    expect(result.enforced).toBe(false)
    expect(result.enforcedBy).toBe("local")
  })

  it("honours local preference when no admin policy applies", () => {
    const result = SandboxPolicy.resolve({
      groupIds: [],
      userId: "u1",
      entries: [],
      localPreference: specWorkspace,
    })
    expect(result.spec.mode).toBe("workspace")
    expect(result.enforced).toBe(false)
  })

  it("enforces user-scoped policy when matching user", () => {
    const result = SandboxPolicy.resolve({
      groupIds: [],
      userId: "user-1",
      entries: [entry("user", "user-1", specWorkspace)],
    })
    expect(result.spec.mode).toBe("workspace")
    expect(result.enforced).toBe(true)
    expect(result.enforcedBy).toBe("user")
  })

  it("enforces group-scoped policy when user is a member", () => {
    const result = SandboxPolicy.resolve({
      groupIds: ["admins", "engineers"],
      userId: "user-1",
      entries: [entry("group", "engineers", specStrict)],
    })
    expect(result.spec.mode).toBe("strict")
    expect(result.enforcedBy).toBe("group")
  })

  it("enforces hostname-scoped policy when machine matches", () => {
    const result = SandboxPolicy.resolve({
      hostname: "LAPTOP-42",
      groupIds: [],
      userId: "user-1",
      entries: [entry("hostname", "laptop-42", specStrict)],
    })
    expect(result.spec.mode).toBe("strict")
    expect(result.enforcedBy).toBe("hostname")
  })

  it("picks the most restrictive mode across multiple matching entries", () => {
    const result = SandboxPolicy.resolve({
      hostname: "host-a",
      groupIds: ["grp"],
      userId: "u1",
      entries: [
        entry("user", "u1", specWorkspace),
        entry("group", "grp", specStrict),
        entry("hostname", "host-a", specWorkspace),
      ],
    })
    expect(result.spec.mode).toBe("strict")
  })

  it("intersects allow-lists instead of unioning them", () => {
    const result = SandboxPolicy.resolve({
      groupIds: ["grp"],
      userId: "u1",
      entries: [
        entry("user", "u1", {
          mode: "workspace",
          allowNetwork: true,
          allowHosts: ["a.example", "b.example"],
          allowPaths: ["/opt/a"],
        }),
        entry("group", "grp", {
          mode: "workspace",
          allowNetwork: true,
          allowHosts: ["b.example", "c.example"],
          allowPaths: ["/opt/b"],
        }),
      ],
    })
    expect(result.spec.allowHosts).toEqual(["b.example"])
    expect(result.spec.allowPaths).toEqual([])
  })

  it("denies network if any applicable entry denies network", () => {
    const result = SandboxPolicy.resolve({
      groupIds: ["grp"],
      userId: "u1",
      entries: [
        entry("user", "u1", { ...specWorkspace, allowNetwork: true }),
        entry("group", "grp", { ...specWorkspace, allowNetwork: false }),
      ],
    })
    expect(result.spec.allowNetwork).toBe(false)
  })

  it("ignores entries not matching the caller", () => {
    const result = SandboxPolicy.resolve({
      groupIds: ["other"],
      userId: "u1",
      entries: [entry("user", "u2", specStrict)],
    })
    expect(result.spec.mode).toBe("off")
  })

  it("hostname matching is case-insensitive", () => {
    const result = SandboxPolicy.resolve({
      hostname: "MYHOST",
      groupIds: [],
      userId: "u1",
      entries: [entry("hostname", "myhost", specStrict)],
    })
    expect(result.enforcedBy).toBe("hostname")
  })
})

describe("SandboxPolicy.applyLocalOverride", () => {
  it("lets local preference tighten an enforced policy", () => {
    const base: SandboxPolicy.Resolution = {
      spec: specWorkspace,
      enforced: true,
      enforcedBy: "group",
      enforcedByDetail: "engineers",
      applied: [entry("group", "engineers", specWorkspace)],
    }
    const next = SandboxPolicy.applyLocalOverride(base, specStrict)
    expect(next.spec.mode).toBe("strict")
    expect(next.enforced).toBe(true)
  })

  it("does not let local preference downgrade an enforced policy", () => {
    const base: SandboxPolicy.Resolution = {
      spec: specStrict,
      enforced: true,
      enforcedBy: "user",
      enforcedByDetail: "u1",
      applied: [entry("user", "u1", specStrict)],
    }
    const next = SandboxPolicy.applyLocalOverride(base, specWorkspace)
    expect(next.spec.mode).toBe("strict")
  })

  it("honours local preference fully when no admin policy applies", () => {
    const base: SandboxPolicy.Resolution = {
      spec: specOff,
      enforced: false,
      enforcedBy: "local",
      enforcedByDetail: null,
      applied: [],
    }
    const next = SandboxPolicy.applyLocalOverride(base, specStrict)
    expect(next.spec.mode).toBe("strict")
    expect(next.enforced).toBe(false)
  })
})

describe("SandboxPolicy.resolveFromMatches", () => {
  it("returns `off` for empty matches + no preference", () => {
    const r = SandboxPolicy.resolveFromMatches([])
    expect(r.spec.mode).toBe("off")
    expect(r.enforced).toBe(false)
  })

  it("uses local preference when no matches", () => {
    const r = SandboxPolicy.resolveFromMatches([], specWorkspace)
    expect(r.spec.mode).toBe("workspace")
    expect(r.enforced).toBe(false)
  })

  it("merges matches to the most restrictive mode", () => {
    const r = SandboxPolicy.resolveFromMatches([
      entry("user", "u1", specWorkspace),
      entry("hostname", "h1", specStrict),
    ])
    expect(r.spec.mode).toBe("strict")
    expect(r.enforced).toBe(true)
    expect(r.enforcedBy).toBe("hostname")
  })
})

describe("SandboxPolicy.isLocked", () => {
  it("true when enforced and mode is not off", () => {
    const r = SandboxPolicy.resolveFromMatches([entry("user", "u1", specStrict)])
    expect(SandboxPolicy.isLocked(r)).toBe(true)
  })

  it("false when not enforced", () => {
    const r = SandboxPolicy.resolveFromMatches([])
    expect(SandboxPolicy.isLocked(r)).toBe(false)
  })
})
