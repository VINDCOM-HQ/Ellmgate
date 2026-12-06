import { describe, expect, it } from "bun:test"
import { consolePageAllowed } from "#lib/console-page-access.ts"
import { GETTING_STARTED_TASK_DEFINITIONS } from "#lib/getting-started/tasks.ts"
import { routeInventory } from "#lib/server/console-route-inventory.test-support.ts"

const ACTION_ROUTES: Readonly<Record<string, { readonly file: string; readonly method: string }>> = {
  "community-license": { file: "license/+page.server.ts", method: "POST" },
  models: { file: "api/v1/models/+server.ts", method: "POST" },
  personas: { file: "api/v1/personas/+server.ts", method: "POST" },
  roles: { file: "api/v1/roles/+server.ts", method: "POST" },
  policies: { file: "api/v1/policies/+server.ts", method: "POST" },
  agents: { file: "api/v1/agents/[id]/revocation/+server.ts", method: "POST" },
  "console-assistant": { file: "api/v1/tenant/+server.ts", method: "PATCH" },
  mcp: { file: "api/v1/mcp-servers/+server.ts", method: "POST" },
}

const inventory = routeInventory()

function actionRequirements(taskId: string): readonly (readonly string[])[] {
  const route = ACTION_ROUTES[taskId]
  if (!route) throw new Error(`no action route for ${taskId}`)
  const gate = inventory.find((entry) => entry.file === route.file)
  if (gate?.kind !== "permission") throw new Error(`${route.file} is not permission-gated`)
  const handler = gate.handlers.find((entry) => entry.method === route.method)
  if (!handler) throw new Error(`${route.file} has no ${route.method} handler`)
  return handler.requirements
}

function pathnameOf(href: string): string {
  return new URL(href, "http://localhost").pathname
}

describe("getting-started task permissions", () => {
  it("names an action route for every task", () => {
    expect(GETTING_STARTED_TASK_DEFINITIONS.map((task) => task.id).sort()).toEqual(Object.keys(ACTION_ROUTES).sort())
  })

  it("requires exactly the permission the console route map requires to act on each task's page", () => {
    for (const task of GETTING_STARTED_TASK_DEFINITIONS) {
      for (const requirement of actionRequirements(task.id)) {
        expect({ task: task.id, permissions: [...requirement].sort() }).toEqual({
          task: task.id,
          permissions: [...task.anyOfPermissions].sort(),
        })
      }
    }
  })

  it("lets every permission a task accepts open the page the task links to", () => {
    for (const task of GETTING_STARTED_TASK_DEFINITIONS) {
      for (const permission of task.anyOfPermissions) {
        expect({
          task: task.id,
          permission,
          opens: consolePageAllowed(pathnameOf(task.href), { console_access: true, [permission]: true }),
        }).toEqual({ task: task.id, permission, opens: true })
      }
    }
  })
})
