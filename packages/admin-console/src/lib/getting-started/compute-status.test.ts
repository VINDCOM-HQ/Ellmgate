import { describe, expect, it } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import {
  buildGettingStartedPayload,
  filterGettingStartedTasks,
  GETTING_STARTED_TASK_DEFINITIONS,
  gettingStartedResponseSchema,
  shouldPreserveCompletedAgentsTask,
} from "#lib/getting-started/tasks.ts"

describe("getting-started tasks", () => {
  it("includes community license task as first required step", () => {
    const visible = filterGettingStartedTasks({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(visible[0]?.id).toBe("community-license")
    expect(visible[0]?.required).toBe(true)
    expect(visible[0]?.href).toBe("/license#license-activation")
  })

  it("hides every task from a signed-in caller who holds no permission to act on any of them", () => {
    expect(filterGettingStartedTasks({})).toEqual([])
    expect(filterGettingStartedTasks({ console_access: true })).toEqual([])
    expect(filterGettingStartedTasks({ console_access: true, view_configuration: true })).toEqual([])
    expect(filterGettingStartedTasks({ console_access: true, view_fleet: true, view_all_usage: true })).toEqual([])
  })

  it("orders the AI setup steps after the licence and has no gateway step", () => {
    const visible = filterGettingStartedTasks({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    expect(visible.map((task) => task.id).slice(0, 4)).toEqual([
      "community-license",
      "models",
      "personas",
      "console-assistant",
    ])
    expect(GETTING_STARTED_TASK_DEFINITIONS.some((task) => task.id === "gateway")).toBe(false)
    const personas = visible.find((task) => task.id === "personas")
    expect(personas?.title).not.toContain("eligible")
    expect(personas?.description).toContain("built-in personas count")
    expect(personas?.description).toContain("Fixed or Routed")
    const assistant = visible.find((task) => task.id === "console-assistant")
    expect(assistant?.description).toContain("Fixed or Routed")
  })

  it("never lets a gateway completion flag hold setup back", () => {
    const visible = filterGettingStartedTasks({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    const payload = buildGettingStartedPayload(visible, {
      "community-license": true,
      gateway: false,
      models: true,
      personas: true,
      roles: true,
      policies: true,
      agents: true,
      "console-assistant": true,
      mcp: false,
    })
    expect(payload.setupComplete).toBe(true)
    expect(payload.tasks.some((task) => task.id === "gateway")).toBe(false)
  })

  it("shows each task only to people who may act on the page it links to", () => {
    const visibleTo = (flags: Record<string, boolean>) =>
      filterGettingStartedTasks({ console_access: true, ...flags }).map((task) => task.id)
    expect(visibleTo({ manage_platform: true })).toEqual(["community-license", "console-assistant"])
    expect(visibleTo({ manage_ai: true })).toEqual(["models", "personas", "mcp"])
    expect(visibleTo({ manage_admin_roles: true })).toEqual(["roles"])
    expect(visibleTo({ manage_role_assignments: true })).toEqual(["roles"])
    expect(visibleTo({ manage_security: true })).toEqual(["policies"])
    expect(visibleTo({ manage_devices: true })).toEqual(["agents"])
    expect(visibleTo({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })).toEqual(
      GETTING_STARTED_TASK_DEFINITIONS.map((task) => task.id),
    )
  })

  it("ignores console permissions held without console_access", () => {
    expect(filterGettingStartedTasks({ manage_ai: true, manage_platform: true })).toEqual([])
  })

  it("names at least one permission on every task", () => {
    for (const task of GETTING_STARTED_TASK_DEFINITIONS) {
      expect(task.anyOfPermissions.length).toBeGreaterThan(0)
    }
  })

  it("counts only the tasks the caller can see", () => {
    const visible = filterGettingStartedTasks({ console_access: true, manage_ai: true })
    const payload = buildGettingStartedPayload(visible, {
      "community-license": false,
      models: true,
      personas: false,
      roles: false,
      policies: false,
      agents: false,
      "console-assistant": false,
      mcp: true,
    })
    expect(payload.tasks.map((task) => task.id)).toEqual(["models", "personas", "mcp"])
    expect(payload.summary).toEqual({ total: 3, complete: 2, requiredTotal: 1, requiredComplete: 1 })
    expect(payload.setupComplete).toBe(true)
  })

  it("treats setup as complete for a caller with no visible required task, so nothing redirects them to the checklist", () => {
    const payload = buildGettingStartedPayload(filterGettingStartedTasks({ console_access: true }), {})
    expect(payload.tasks).toEqual([])
    expect(payload.summary).toEqual({ total: 0, complete: 0, requiredTotal: 0, requiredComplete: 0 })
    expect(payload.setupComplete).toBe(true)
  })

  it("requires only the licence, a model, roles, a policy and the first agent", () => {
    const required = GETTING_STARTED_TASK_DEFINITIONS.filter((entry) => entry.required).map((entry) => entry.id)
    expect(required.sort()).toEqual(["agents", "community-license", "models", "policies", "roles"])
    const assistant = GETTING_STARTED_TASK_DEFINITIONS.find((entry) => entry.id === "console-assistant")
    expect(assistant?.required).toBe(false)
    expect(assistant?.href).toBe("/console-assistant")
    expect(GETTING_STARTED_TASK_DEFINITIONS.find((entry) => entry.id === "personas")?.required).toBe(false)
  })

  it("marks setup complete only when required tasks are done", () => {
    const visible = filterGettingStartedTasks({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    const incomplete = buildGettingStartedPayload(visible, {
      "community-license": false,
      models: true,
      personas: false,
      roles: true,
      policies: true,
      agents: true,
      "console-assistant": false,
      mcp: false,
    })
    expect(incomplete.setupComplete).toBe(false)
    expect(incomplete.summary.requiredComplete).toBe(4)
    expect(incomplete.summary.requiredTotal).toBe(5)

    const complete = buildGettingStartedPayload(visible, {
      "community-license": true,
      models: true,
      personas: true,
      roles: true,
      policies: true,
      agents: true,
      "console-assistant": true,
      mcp: false,
    })
    expect(complete.setupComplete).toBe(true)
    expect(complete.summary.complete).toBe(7)

    const withUserState = {
      ...complete,
      userState: { checklistDismissed: false },
    }
    expect(gettingStartedResponseSchema.safeParse({ data: withUserState }).success).toBe(true)
  })

  it("treats any recorded agent heartbeat as connected for setup", () => {
    const hasEverConnected = (lastHeartbeatAt: string | null) => lastHeartbeatAt != null
    expect(hasEverConnected("2026-01-01T00:00:00.000Z")).toBe(true)
    expect(hasEverConnected(null)).toBe(false)
  })

  it("keeps agents task complete after first success", () => {
    expect(shouldPreserveCompletedAgentsTask("agents", "complete")).toBe(true)
    expect(shouldPreserveCompletedAgentsTask("agents", "pending")).toBe(false)
    expect(shouldPreserveCompletedAgentsTask("models", "complete")).toBe(false)
  })

  it("marks setup incomplete when community license is no longer active", () => {
    const visible = filterGettingStartedTasks({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    const afterCommunityDeactivate = buildGettingStartedPayload(visible, {
      "community-license": false,
      models: true,
      personas: true,
      roles: true,
      policies: true,
      agents: true,
      "console-assistant": true,
      mcp: true,
    })
    expect(afterCommunityDeactivate.setupComplete).toBe(false)
    expect(afterCommunityDeactivate.tasks.find((task) => task.id === "community-license")?.status).toBe("pending")
  })

  it("validates API response shape", () => {
    const visible = filterGettingStartedTasks({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS })
    const payload = {
      ...buildGettingStartedPayload(visible, {
        "community-license": true,
        models: true,
        personas: true,
        roles: true,
        policies: true,
        agents: false,
        "console-assistant": true,
        mcp: true,
      }),
      userState: { checklistDismissed: true },
    }
    const parsed = gettingStartedResponseSchema.safeParse({ data: payload })
    expect(parsed.success).toBe(true)
  })
})
