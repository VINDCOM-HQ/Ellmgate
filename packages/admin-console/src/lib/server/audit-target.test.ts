import { describe, expect, it } from "bun:test"
import { deriveAuditTarget } from "./audit-target"

const ID = "c0000000-0000-4000-8000-000000000001"
const CHILD = "c0000000-0000-4000-8000-000000000002"

describe("deriveAuditTarget", () => {
  it("names the collection for a collection POST instead of the API version", () => {
    expect(deriveAuditTarget("/api/v1/models")).toEqual({ resource: "models", resourceId: undefined })
  })

  it("takes the id from a member route", () => {
    expect(deriveAuditTarget(`/api/v1/models/${ID}`)).toEqual({ resource: "models", resourceId: ID })
  })

  it("keeps the action segment of a nested member route and never uses the id as the resource", () => {
    expect(deriveAuditTarget(`/api/v1/agents/${ID}/revoke`)).toEqual({ resource: "agents.revoke", resourceId: ID })
  })

  it("uses the last id for nested resources", () => {
    expect(deriveAuditTarget(`/api/v1/users/${ID}/roles/${CHILD}`)).toEqual({
      resource: "users.roles",
      resourceId: CHILD,
    })
  })

  it("derives from the route template when one is given", () => {
    expect(deriveAuditTarget(`/api/v1/observability/alerts/${ID}`, "/api/v1/observability/alerts/[id]")).toEqual({
      resource: "observability.alerts",
      resourceId: ID,
    })
  })

  it("treats a template parameter as an id even when it is not a uuid, but only records uuids", () => {
    expect(deriveAuditTarget("/api/v1/skills/web-search", "/api/v1/skills/[slug]")).toEqual({
      resource: "skills",
      resourceId: undefined,
    })
  })

  it("ignores layout groups in the template", () => {
    expect(deriveAuditTarget(`/settings/${ID}`, "/(app)/settings/[id]")).toEqual({
      resource: "settings",
      resourceId: ID,
    })
  })

  it("falls back to the path when the template does not match its shape", () => {
    expect(deriveAuditTarget("/api/v1/files/a/b/c", "/api/v1/files/[...path]")).toEqual({
      resource: "files.a.b.c",
      resourceId: undefined,
    })
  })

  it("does not treat a plain word segment as an id", () => {
    expect(deriveAuditTarget("/api/v1/model-catalog")).toEqual({ resource: "model-catalog", resourceId: undefined })
  })

  it("caps the resource length to the column size", () => {
    const long = `/api/v1/${"segment/".repeat(40)}`
    expect(deriveAuditTarget(long).resource.length).toBeLessThanOrEqual(128)
  })
})
